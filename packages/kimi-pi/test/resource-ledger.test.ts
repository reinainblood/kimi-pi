import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fauxAssistantMessage, fauxThinking, fauxToolCall, getSystemMessageText } from "@earendil-works/pi-ai";
import { afterEach, describe, expect, it } from "vitest";
import { createHarness, getAssistantTexts, type Harness } from "../../coding-agent/test/suite/harness.ts";
import { createKimiResourceLedger, planArtifactWrite } from "../src/resource-ledger.ts";

describe("Kimi resource ledger", () => {
	const harnesses: Harness[] = [];

	afterEach(() => {
		while (harnesses.length > 0) harnesses.pop()?.cleanup();
	});

	it("plans dense artifacts across bounded tool calls", () => {
		expect(planArtifactWrite(200_000, "code", 32_768)).toEqual({
			estimatedTokens: 100_000,
			recommendedChunks: 4,
			maximumCharactersPerChunk: 65_536,
			maxArtifactChunkTokens: 32_768,
		});
	});

	it("persists checkpoints through the kimi_resources tool", async () => {
		const harness = await createHarness({
			extensionFactories: [
				createKimiResourceLedger({
					outputCapTokens: 1000,
					warningThresholdTokens: 800,
					ledgerDirectory: ".kimi-test",
				}),
			],
		});
		harnesses.push(harness);
		harness.setResponses([
			fauxAssistantMessage(
				fauxToolCall("kimi_resources", {
					action: "checkpoint",
					summary: "Parsed the input and created a file skeleton.",
					nextAction: "Append the first bounded section.",
					artifacts: ["output.txt: skeleton"],
				}),
				{ stopReason: "toolUse" },
			),
			fauxAssistantMessage("checkpoint complete"),
		]);

		await harness.session.prompt("start");
		await harness.session.agent.waitForIdle();

		const ledgerPath = join(harness.tempDir, ".kimi-test", "resource-ledger.json");
		expect(existsSync(ledgerPath)).toBe(true);
		const ledger = JSON.parse(readFileSync(ledgerPath, "utf8"));
		expect(ledger.checkpoints).toHaveLength(1);
		expect(ledger.checkpoints[0].nextAction).toBe("Append the first bounded section.");
	});

	it("continues the same session after an output-length stop", async () => {
		const harness = await createHarness({
			extensionFactories: [
				createKimiResourceLedger({
					outputCapTokens: 100,
					warningThresholdTokens: 25,
					ledgerDirectory: ".kimi-test",
				}),
			],
		});
		harnesses.push(harness);
		harness.setResponses([
			fauxAssistantMessage("x".repeat(200), { stopReason: "length" }),
			fauxAssistantMessage("recovered with another turn"),
		]);

		await harness.session.prompt("start");
		await harness.session.agent.waitForIdle();

		expect(getAssistantTexts(harness)).toEqual(["x".repeat(200), "recovered with another turn"]);
		const recoveryMessages = harness.session.messages.filter(
			(message) => message.role === "custom" && message.customType === "kimi-output-limit-recovery",
		);
		expect(recoveryMessages).toHaveLength(1);
		const recoveryMessage = recoveryMessages[0];
		if (!recoveryMessage || recoveryMessage.role !== "custom") throw new Error("Missing recovery message");
		expect(recoveryMessage.content).toContain("Continue in the same session using the available history");
		const ledgerPath = join(harness.tempDir, ".kimi-test", "resource-ledger.json");
		const ledger = JSON.parse(readFileSync(ledgerPath, "utf8"));
		expect(ledger.lengthRecoveries).toBe(1);
	});

	it("recovers repeatedly without duplicate continuation turns", async () => {
		const harness = await createHarness({
			extensionFactories: [
				createKimiResourceLedger({
					outputCapTokens: 100,
					warningThresholdTokens: 25,
					ledgerDirectory: ".kimi-test",
				}),
			],
		});
		harnesses.push(harness);
		harness.setResponses([
			fauxAssistantMessage("a".repeat(200), { stopReason: "length" }),
			fauxAssistantMessage("b".repeat(200), { stopReason: "length" }),
			fauxAssistantMessage("recovered after two limits"),
		]);

		await harness.session.prompt("start");
		await harness.session.agent.waitForIdle();

		expect(getAssistantTexts(harness)).toEqual(["a".repeat(200), "b".repeat(200), "recovered after two limits"]);
		const recoveryMessages = harness.session.messages.filter(
			(message) => message.role === "custom" && message.customType === "kimi-output-limit-recovery",
		);
		expect(recoveryMessages).toHaveLength(2);
		const ledgerPath = join(harness.tempDir, ".kimi-test", "resource-ledger.json");
		const ledger = JSON.parse(readFileSync(ledgerPath, "utf8"));
		expect(ledger.lengthRecoveries).toBe(2);
		expect(harness.getPendingResponseCount()).toBe(0);
	});

	it("queues one checkpoint turn after a high non-truncated response", async () => {
		const harness = await createHarness({
			extensionFactories: [
				createKimiResourceLedger({
					outputCapTokens: 100,
					warningThresholdTokens: 25,
					ledgerDirectory: ".kimi-test",
				}),
			],
		});
		harnesses.push(harness);
		harness.setResponses([
			fauxAssistantMessage("x".repeat(200)),
			fauxAssistantMessage("checkpointed on the follow-up"),
		]);

		await harness.session.prompt("start");
		await harness.session.agent.waitForIdle();

		expect(getAssistantTexts(harness)).toEqual(["x".repeat(200), "checkpointed on the follow-up"]);
		const budgetMessages = harness.session.messages.filter(
			(message) => message.role === "custom" && message.customType === "kimi-output-budget",
		);
		expect(budgetMessages).toHaveLength(1);
		expect(harness.getPendingResponseCount()).toBe(0);
	});

	it("does not queue a warning after the response already called a tool", async () => {
		const harness = await createHarness({
			extensionFactories: [
				createKimiResourceLedger({
					outputCapTokens: 100,
					warningThresholdTokens: 25,
					ledgerDirectory: ".kimi-test",
				}),
			],
		});
		harnesses.push(harness);
		harness.setResponses([
			fauxAssistantMessage(
				fauxToolCall("kimi_resources", {
					action: "checkpoint",
					summary: "x".repeat(200),
					nextAction: "Finish.",
				}),
				{ stopReason: "toolUse" },
			),
			fauxAssistantMessage("done"),
		]);

		await harness.session.prompt("start");
		await harness.session.agent.waitForIdle();

		const budgetMessages = harness.session.messages.filter(
			(message) => message.role === "custom" && message.customType === "kimi-output-budget",
		);
		expect(budgetMessages).toHaveLength(0);
		expect(getAssistantTexts(harness)).toEqual(["", "done"]);
		expect(harness.getPendingResponseCount()).toBe(0);
	});

	it("injects the Kimi resource protocol once", async () => {
		let providerSystemPrompt = "";
		const harness = await createHarness({
			extensionFactories: [createKimiResourceLedger()],
		});
		harnesses.push(harness);
		harness.setResponses([
			(context) => {
				providerSystemPrompt = context.messages
					.filter((message) => message.role === "system")
					.map(getSystemMessageText)
					.join("\n\n");
				return fauxAssistantMessage("done");
			},
		]);

		await harness.session.prompt("start");
		await harness.session.agent.waitForIdle();

		expect(providerSystemPrompt.match(/## Kimi resource-accounting protocol/g)).toHaveLength(1);
	});

	it.each(["stop", "length"] as const)(
		"keeps streamed reasoning in session history through %s recovery",
		async (stopReason) => {
			const thinking = {
				...fauxThinking("synthetic reasoning fixture ".repeat(12)),
				thinkingSignature: "reasoning_content",
			};
			let streamingUpdates = 0;
			let warningsDuringStream = 0;
			let firstResponseEnded = false;
			const harness = await createHarness({
				extensionFactories: [
					createKimiResourceLedger({ outputCapTokens: 1000, warningThresholdTokens: 25 }),
					(pi) => {
						pi.on("message_update", (_event, ctx) => {
							if (firstResponseEnded) return;
							streamingUpdates++;
							warningsDuringStream += ctx.sessionManager
								.getBranch()
								.filter(
									(entry) => entry.type === "custom_message" && entry.customType.startsWith("kimi-output-"),
								).length;
						});
						pi.on("message_end", (event) => {
							if (event.message.role === "assistant") firstResponseEnded = true;
						});
					},
				],
			});
			harnesses.push(harness);
			harness.setResponses([
				fauxAssistantMessage(thinking, { stopReason }),
				(context) => {
					const prior = context.messages.find((message) => message.role === "assistant");
					expect(prior?.content).toEqual([thinking]);
					return fauxAssistantMessage("done");
				},
			]);
			await harness.session.prompt("start");
			await harness.session.agent.waitForIdle();
			expect(streamingUpdates).toBeGreaterThan(0);
			expect(warningsDuringStream).toBe(0);
			expect(harness.session.messages.filter((message) => message.role === "assistant")[0].content).toEqual([
				thinking,
			]);
			expect(getAssistantTexts(harness)).toEqual(["", "done"]);
			expect(harness.getPendingResponseCount()).toBe(0);
		},
	);

	it.each(["aborted", "error"] as const)("does not restart a response ending with %s", async (stopReason) => {
		const harness = await createHarness({
			settings: { retry: { enabled: false } },
			extensionFactories: [createKimiResourceLedger({ outputCapTokens: 1000, warningThresholdTokens: 25 })],
		});
		harnesses.push(harness);
		harness.setResponses([
			fauxAssistantMessage(fauxThinking("synthetic reasoning fixture ".repeat(12)), { stopReason }),
		]);
		await harness.session.prompt("start");
		await harness.session.agent.waitForIdle();
		expect(harness.session.messages.filter((message) => message.role === "custom")).toHaveLength(0);
		expect(harness.session.messages.filter((message) => message.role === "assistant")).toHaveLength(1);
	});
});
