"use client";

import { useState, useCallback } from "react";
import type {
  PrizeCategoryInput,
  UserId,
  AccountInfo,
  RaffleView,
  LogEntry,
  DrawMode,
  PrizesDrawnEvent,
  UserRequest,
} from "@/lib/types";
import { generateRandomHex } from "@/lib/near";
import { convertMpcSignature } from "@/lib/mpc-signature";
import { signTeePayload } from "@/lib/tee-signer";
import {
  createRaffle,
  getRaffle,
  deriveEvmUserId,
  getAccount,
  signMessage,
  randomNumberRequest,
  randomNumberResponse,
  getRandomnessRequestsPaged,
  parseRaffleIdFromLogs,
  parsePrizesDrawnEvents,
} from "@/lib/contracts";
import { verifyDrawResults, type VerificationResult } from "@/lib/verify";

const USER_ACCOUNT = process.env.NEXT_PUBLIC_USER_ACCOUNT || "";
const TEE_ACCOUNT = process.env.NEXT_PUBLIC_TEE_ACCOUNT || "";
const RANDOMNESS_CONTRACT = process.env.NEXT_PUBLIC_RANDOMNESS_CONTRACT || "";
const RAFFLE_CONTRACT = process.env.NEXT_PUBLIC_RAFFLE_CONTRACT || "";
const TOKEN = process.env.NEXT_PUBLIC_TOKEN || "";
const TEE_PRIVATE_KEY = process.env.NEXT_PUBLIC_TEE_PRIVATE_KEY || "";

const NETWORK_ID = process.env.NEXT_PUBLIC_NETWORK_ID || "testnet";
const EXPLORER_BASE =
  NETWORK_ID === "mainnet"
    ? "https://nearblocks.io/txns"
    : `https://${NETWORK_ID}.nearblocks.io/txns`;

interface DrawRound {
  roundIndex: number;
  events: PrizesDrawnEvent[];
  priorWinners: string[];
  txHash: string;
}

export default function Home() {
  const [raffleName, setRaffleName] = useState("Demo Raffle");
  const [participantsText, setParticipantsText] = useState(
    "Alice\nBob\nCharlie\nDave\nEve\nFrank\nGrace\nHelen\nIvy\nJack"
  );
  const [categories, setCategories] = useState<PrizeCategoryInput[]>([
    { name: "First Prize", count: 1 },
    { name: "Second Prize", count: 2 },
    { name: "Third Prize", count: 3 },
  ]);
  const [raffleId, setRaffleId] = useState<number | null>(null);

  const [userId, setUserId] = useState<UserId | null>(null);
  const [accountInfo, setAccountInfo] = useState<AccountInfo | null>(null);

  const [drawModeType, setDrawModeType] = useState<"All" | "Category">("All");
  const [categoryIndex, setCategoryIndex] = useState(0);
  const [categoryCount, setCategoryCount] = useState(1);

  const [raffleResult, setRaffleResult] = useState<RaffleView | null>(null);
  const [drawRounds, setDrawRounds] = useState<DrawRound[]>([]);
  const [verification, setVerification] = useState<VerificationResult | null>(
    null
  );

  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [loading, setLoading] = useState<Record<string, boolean>>({});

  const [pendingRequests, setPendingRequests] = useState<UserRequest[]>([]);
  const [selectedPendingRequest, setSelectedPendingRequest] =
    useState<UserRequest | null>(null);
  const [latestSubmittedRequest, setLatestSubmittedRequest] =
    useState<UserRequest | null>(null);

  const addLog = useCallback(
    (
      action: string,
      status: LogEntry["status"],
      txHash?: string,
      detail?: string
    ) => {
      setLogs((prev) => [
        { timestamp: Date.now(), action, status, txHash, detail },
        ...prev,
      ]);
    },
    []
  );

  const setStepLoading = (step: string, value: boolean) =>
    setLoading((prev) => ({ ...prev, [step]: value }));

  const isSameRequest = (a: UserRequest, b: UserRequest) =>
    a.user_payload === b.user_payload && a.user_signature === b.user_signature;

  const fetchUserInfo = useCallback(async () => {
    setStepLoading("userInfo", true);
    try {
      const uid = await deriveEvmUserId(USER_ACCOUNT);
      setUserId(uid);
      const acc = await getAccount(uid);
      setAccountInfo(acc);
      addLog(
        "Fetch user info",
        "success",
        undefined,
        `EVM: ${uid.Evm}, nonce: ${acc?.nonce ?? "N/A"}`
      );
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      addLog("Fetch user info", "error", undefined, msg);
    } finally {
      setStepLoading("userInfo", false);
    }
  }, [addLog]);

  const fetchRaffleResult = useCallback(
    async (id?: number) => {
      const rid = id ?? raffleId;
      if (rid === null) return;
      setStepLoading("result", true);
      try {
        const result = await getRaffle(rid);
        setRaffleResult(result);
        addLog(
          "View results",
          "success",
          undefined,
          `${result?.all_winners.length ?? 0} winner(s)`
        );
      } catch (e: unknown) {
        const msg = e instanceof Error ? e.message : String(e);
        addLog("View results", "error", undefined, msg);
      } finally {
        setStepLoading("result", false);
      }
    },
    [raffleId, addLog]
  );

  const refreshPendingRequests = useCallback(async () => {
    setStepLoading("pendingRequests", true);
    try {
      const requests = await getRandomnessRequestsPaged(0, 50);
      setPendingRequests(requests);
      setSelectedPendingRequest((current) => {
        if (requests.length === 0) return null;
        if (current) {
          const match = requests.find((req) => isSameRequest(req, current));
          if (match) return match;
        }
        if (latestSubmittedRequest) {
          const latest = requests.find((req) =>
            isSameRequest(req, latestSubmittedRequest)
          );
          if (latest) return latest;
        }
        return requests[0];
      });
      addLog(
        "Refresh pending requests",
        "success",
        undefined,
        `${requests.length} pending request(s)`
      );
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      addLog("Refresh pending requests", "error", undefined, msg);
    } finally {
      setStepLoading("pendingRequests", false);
    }
  }, [addLog, latestSubmittedRequest]);

  const handleCreateRaffle = async () => {
    setStepLoading("create", true);
    addLog("Create raffle", "pending");
    try {
      const participants = participantsText
        .split("\n")
        .map((s) => s.trim())
        .filter(Boolean);
      if (participants.length === 0) {
        throw new Error("Participants list is empty");
      }

      const res = await createRaffle(raffleName, participants, categories);
      const id = parseRaffleIdFromLogs(res.logs);
      if (id === null) {
        throw new Error("Failed to parse raffle_id from logs");
      }

      setRaffleId(id);
      setDrawRounds([]);
      setVerification(null);
      setLatestSubmittedRequest(null);
      addLog("Create raffle", "success", res.txHash, `raffle_id = ${id}`);

      await fetchUserInfo();
      await fetchRaffleResult(id);
      await refreshPendingRequests();
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      addLog("Create raffle", "error", undefined, msg);
    } finally {
      setStepLoading("create", false);
    }
  };

  const handleSignAndRequest = async () => {
    if (raffleId === null || !userId || !accountInfo) return;

    setStepLoading("request", true);
    setVerification(null);
    try {
      const preDrawRaffle = await getRaffle(raffleId);
      const priorWinners = preDrawRaffle?.all_winners ?? [];

      const mode: DrawMode =
        drawModeType === "All"
          ? "All"
          : {
              Category: {
                category_index: categoryIndex,
                count: categoryCount,
              },
            };

      const drawMessage = JSON.stringify({ raffle_id: raffleId, mode });
      const randomSeed = generateRandomHex(32);
      const deadline = String(Date.now() + 600_000);

      const userPayload = {
        user_id: userId,
        nonce: accountInfo.nonce,
        deadline,
        fee_token: TOKEN,
        random_seed: randomSeed,
        callback: {
          contract_id: RAFFLE_CONTRACT,
          message: drawMessage,
        },
      };
      const userPayloadJson = JSON.stringify(userPayload);

      addLog(
        "MPC sign",
        "pending",
        undefined,
        "Waiting for MPC signature..."
      );
      const { mpcResponse, txHash: signTxHash } = await signMessage(
        userPayloadJson
      );
      const userSignatureHex = convertMpcSignature(mpcResponse);
      addLog(
        "MPC sign",
        "success",
        signTxHash,
        `signature: ${userSignatureHex.slice(0, 20)}...`
      );

      const userRequest: UserRequest = {
        user_payload: userPayloadJson,
        user_signature: userSignatureHex,
      };

      setLatestSubmittedRequest(userRequest);

      addLog("Submit randomness request", "pending");
      const requestResult = await randomNumberRequest(userRequest);
      addLog(
        "Submit randomness request",
        "success",
        requestResult.txHash,
        "random_number_request completed"
      );

      const events = parsePrizesDrawnEvents(requestResult.logs);
      if (events.length > 0) {
        const round: DrawRound = {
          roundIndex: drawRounds.length,
          events,
          priorWinners,
          txHash: requestResult.txHash,
        };
        setDrawRounds((prev) => [...prev, round]);
        addLog(
          "Request completed",
          "success",
          requestResult.txHash,
          `Draw complete, ${events.length} category(s) drawn`
        );
        setLatestSubmittedRequest((current) =>
          current && isSameRequest(current, userRequest) ? null : current
        );
        await fetchRaffleResult();
      }

      await fetchUserInfo();
      await refreshPendingRequests();
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      addLog("Sign & request randomness", "error", undefined, msg);
    } finally {
      setStepLoading("request", false);
    }
  };

  const handleMockRespond = async () => {
    const request = selectedPendingRequest ?? latestSubmittedRequest;
    if (!request) return;

    setStepLoading("mockRespond", true);
    try {
      const teeRandomSeed = generateRandomHex(32);
      const { teePayload, teeSignature } = signTeePayload(
        request.user_payload,
        request.user_signature,
        teeRandomSeed,
        TEE_PRIVATE_KEY
      );
      addLog("Mock TEE sign", "success", undefined, "Local Ed25519 signing done");

      addLog(
        "Submit randomness response",
        "pending",
        undefined,
        "Calling random_number_response..."
      );
      const responseResult = await randomNumberResponse(request, {
        tee_payload: teePayload,
        tee_signature: teeSignature,
      });

      addLog(
        "Submit randomness response",
        "success",
        responseResult.txHash,
        "random_number_response submitted"
      );

      setLatestSubmittedRequest((current) =>
        current && isSameRequest(current, request) ? null : current
      );

      await fetchUserInfo();
      await refreshPendingRequests();
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      addLog("Mock TEE response", "error", undefined, msg);
    } finally {
      setStepLoading("mockRespond", false);
    }
  };

  const handleVerify = async () => {
    if (!raffleResult || drawRounds.length === 0) return;
    setStepLoading("verify", true);
    addLog("Verify", "pending", undefined, "Reconstructing winners...");
    try {
      const participants = raffleResult.participants;
      const allRoundResults: VerificationResult = { passed: true, rounds: [] };

      for (const round of drawRounds) {
        const result = await verifyDrawResults(
          participants,
          round.events,
          round.priorWinners
        );
        allRoundResults.rounds.push(...result.rounds);
        if (!result.passed) allRoundResults.passed = false;
      }

      setVerification(allRoundResults);
      const passCount = allRoundResults.rounds.filter((r) => r.passed).length;
      addLog(
        "Verify",
        allRoundResults.passed ? "success" : "error",
        undefined,
        `${passCount}/${allRoundResults.rounds.length} round(s) passed`
      );
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      addLog("Verify", "error", undefined, msg);
    } finally {
      setStepLoading("verify", false);
    }
  };

  const addCategory = () =>
    setCategories((prev) => [...prev, { name: "", count: 1 }]);
  const removeCategory = (i: number) =>
    setCategories((prev) => prev.filter((_, idx) => idx !== i));
  const updateCategory = (
    i: number,
    field: "name" | "count",
    value: string
  ) =>
    setCategories((prev) =>
      prev.map((c, idx) =>
        idx === i
          ? {
              ...c,
              [field]: field === "count" ? parseInt(value) || 0 : value,
            }
          : c
      )
    );

  return (
    <main className="max-w-5xl mx-auto p-6 space-y-8">
      <h1 className="text-2xl font-bold">
        Raffle Async Demo — Randomness Infura
      </h1>

      <section className="p-4 bg-gray-100 dark:bg-gray-800 rounded-lg text-sm font-mono space-y-1">
        <div>User: {USER_ACCOUNT}</div>
        <div>TEE: {TEE_ACCOUNT}</div>
        <div>Randomness Contract: {RANDOMNESS_CONTRACT}</div>
        <div>Raffle Contract: {RAFFLE_CONTRACT}</div>
        <div>Token: {TOKEN}</div>
      </section>

      <section className="p-4 border rounded-lg space-y-4">
        <h2 className="text-lg font-semibold">1. Create Raffle</h2>

        <div>
          <label className="block text-sm font-medium mb-1">Raffle Name</label>
          <input
            className="w-full border rounded px-3 py-2 dark:bg-gray-900"
            value={raffleName}
            onChange={(e) => setRaffleName(e.target.value)}
          />
        </div>

        <div>
          <label className="block text-sm font-medium mb-1">
            Participants (one per line)
          </label>
          <textarea
            className="w-full border rounded px-3 py-2 h-32 font-mono text-sm dark:bg-gray-900"
            value={participantsText}
            onChange={(e) => setParticipantsText(e.target.value)}
          />
        </div>

        <div>
          <label className="block text-sm font-medium mb-1">
            Prize Categories
          </label>
          {categories.map((cat, i) => (
            <div key={i} className="flex gap-2 mb-2 items-center">
              <input
                className="border rounded px-2 py-1 flex-1 dark:bg-gray-900"
                placeholder="Category name"
                value={cat.name}
                onChange={(e) => updateCategory(i, "name", e.target.value)}
              />
              <input
                className="border rounded px-2 py-1 w-20 dark:bg-gray-900"
                type="number"
                min={1}
                value={cat.count}
                onChange={(e) => updateCategory(i, "count", e.target.value)}
              />
              <span className="text-sm text-gray-500">winners</span>
              <button
                className="text-red-500 text-sm hover:underline"
                onClick={() => removeCategory(i)}
              >
                Remove
              </button>
            </div>
          ))}
          <button
            className="text-blue-500 text-sm hover:underline"
            onClick={addCategory}
          >
            + Add Category
          </button>
        </div>

        <button
          className="bg-blue-600 text-white px-6 py-2 rounded hover:bg-blue-700 disabled:opacity-50"
          onClick={handleCreateRaffle}
          disabled={loading.create}
        >
          {loading.create ? "Creating..." : "Create Raffle"}
        </button>

        {raffleId !== null && (
          <div className="text-green-600 font-medium">
            Raffle created, ID: {raffleId}
          </div>
        )}
      </section>

      {userId && (
        <section className="p-4 border rounded-lg space-y-2">
          <h2 className="text-lg font-semibold">2. User Info</h2>
          <div className="text-sm font-mono space-y-1">
            <div>EVM Address: {userId.Evm}</div>
            <div>Nonce: {accountInfo?.nonce ?? "N/A"}</div>
            <div>
              Token Balance:{" "}
              {accountInfo?.tokens
                ? Object.entries(accountInfo.tokens)
                    .map(([k, v]) => `${k}: ${v}`)
                    .join(", ") || "None"
                : "N/A"}
            </div>
          </div>
          <button
            className="text-blue-500 text-sm hover:underline"
            onClick={fetchUserInfo}
            disabled={loading.userInfo}
          >
            {loading.userInfo ? "Refreshing..." : "Refresh"}
          </button>
        </section>
      )}

      {raffleId !== null && userId && (
        <section className="p-4 border rounded-lg space-y-4">
          <h2 className="text-lg font-semibold">3. Request Randomness</h2>

          <div className="flex gap-4 items-center">
            <label className="text-sm font-medium">Draw Mode:</label>
            <select
              className="border rounded px-2 py-1 dark:bg-gray-900"
              value={drawModeType}
              onChange={(e) =>
                setDrawModeType(e.target.value as "All" | "Category")
              }
            >
              <option value="All">Draw All</option>
              <option value="Category">By Category</option>
            </select>
          </div>

          {drawModeType === "Category" && (
            <div className="flex gap-4 items-center">
              <div>
                <label className="text-sm">Category Index:</label>
                <input
                  className="border rounded px-2 py-1 w-20 ml-2 dark:bg-gray-900"
                  type="number"
                  min={0}
                  value={categoryIndex}
                  onChange={(e) =>
                    setCategoryIndex(parseInt(e.target.value) || 0)
                  }
                />
              </div>
              <div>
                <label className="text-sm">Count:</label>
                <input
                  className="border rounded px-2 py-1 w-20 ml-2 dark:bg-gray-900"
                  type="number"
                  min={1}
                  value={categoryCount}
                  onChange={(e) =>
                    setCategoryCount(parseInt(e.target.value) || 1)
                  }
                />
              </div>
            </div>
          )}

          <div className="text-xs text-gray-500">
            Flow: Build UserPayload → MPC Sign → random_number_request → Mock
            TEE reads pending queue → random_number_response
          </div>

          <div className="flex gap-4 items-center flex-wrap">
            <button
              className="bg-green-600 text-white px-6 py-2 rounded hover:bg-green-700 disabled:opacity-50"
              onClick={handleSignAndRequest}
              disabled={loading.request || loading.mockRespond}
            >
              {loading.request ? "Requesting..." : "Sign & Request Randomness"}
            </button>

            {/* <button
              className="bg-yellow-600 text-white px-6 py-2 rounded hover:bg-yellow-700 disabled:opacity-50"
              onClick={refreshPendingRequests}
              disabled={loading.pendingRequests}
            >
              {loading.pendingRequests ? "Refreshing..." : "Refresh Pending Requests"}
            </button> */}
          </div>
        </section>
      )}

      {/* <section className="p-4 border rounded-lg space-y-4">
        <h2 className="text-lg font-semibold">4. Pending Randomness Requests</h2>

        <div className="text-sm text-gray-500">
          {pendingRequests.length} pending request(s) on-chain
        </div>

        {pendingRequests.length > 0 ? (
          <div className="space-y-3">
            {pendingRequests.map((request, index) => {
              const selected =
                selectedPendingRequest && isSameRequest(selectedPendingRequest, request);
              return (
                <button
                  key={`${request.user_signature}-${index}`}
                  type="button"
                  onClick={() => setSelectedPendingRequest(request)}
                  className={`w-full text-left p-3 rounded border ${
                    selected
                      ? "border-blue-500 bg-blue-50 dark:bg-blue-900/20"
                      : "border-gray-200 dark:border-gray-700"
                  }`}
                >
                  <div className="text-sm font-medium">
                    Request #{index + 1}
                  </div>
                  <div className="text-xs font-mono text-gray-500 break-all mt-1">
                    user_signature: {request.user_signature}
                  </div>
                  <div className="text-xs font-mono text-gray-500 break-all mt-1">
                    user_payload: {request.user_payload}
                  </div>
                </button>
              );
            })}
          </div>
        ) : (
          <div className="text-gray-400 text-sm">No pending requests</div>
        )}

        <div className="flex gap-4 items-center flex-wrap">
          <button
            className="bg-orange-600 text-white px-6 py-2 rounded hover:bg-orange-700 disabled:opacity-50"
            onClick={handleMockRespond}
            disabled={loading.mockRespond || pendingRequests.length === 0}
          >
            {loading.mockRespond ? "Responding..." : "Respond as Mock TEE"}
          </button>
          {selectedPendingRequest && (
            <span className="text-sm text-gray-500">Selected 1 request</span>
          )}
        </div>
      </section> */}

      {raffleResult && (
        <section className="p-4 border rounded-lg space-y-4">
          <h2 className="text-lg font-semibold">5. Results</h2>
          <div className="text-sm">
            <span className="font-medium">{raffleResult.name}</span>
            <span className="text-gray-500 ml-2">
              ({raffleResult.participants.length} participants,{" "}
              {raffleResult.all_winners.length} winner(s))
            </span>
          </div>

          {raffleResult.categories.map((cat, i) => (
            <div key={i} className="border-l-4 border-blue-500 pl-4">
              <div className="font-medium">
                {cat.name}
                <span className="text-gray-500 text-sm ml-2">
                  ({cat.winners.length}/{cat.count})
                </span>
              </div>
              {cat.winners.length > 0 ? (
                <ul className="list-disc list-inside text-sm mt-1">
                  {cat.winners.map((w, j) => (
                    <li key={j}>
                      {w}
                      <span className="text-gray-400 ml-1">(#{j + 1})</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <div className="text-gray-400 text-sm">Not drawn yet</div>
              )}
            </div>
          ))}

          <button
            className="text-blue-500 text-sm hover:underline"
            onClick={() => fetchRaffleResult()}
            disabled={loading.result}
          >
            {loading.result ? "Refreshing..." : "Refresh Results"}
          </button>
        </section>
      )}

      {drawRounds.length > 0 && raffleResult && (
        <section className="p-4 border rounded-lg space-y-4">
          <h2 className="text-lg font-semibold">6. Verify</h2>
          <div className="text-xs text-gray-500">
            Reconstruct winners from PrizesDrawn event logs using the same
            sha256(seed || rank) algorithm, then compare with on-chain results.
          </div>

          <div className="text-sm text-gray-500">
            {drawRounds.length} draw round(s) recorded
          </div>

          <button
            className="bg-purple-600 text-white px-6 py-2 rounded hover:bg-purple-700 disabled:opacity-50"
            onClick={handleVerify}
            disabled={loading.verify}
          >
            {loading.verify ? "Verifying..." : "Verify Results"}
          </button>

          {verification && (
            <div className="space-y-2">
              <div
                className={`font-semibold ${
                  verification.passed ? "text-green-600" : "text-red-600"
                }`}
              >
                {verification.passed ? "PASSED" : "FAILED"} —{" "}
                {verification.rounds.filter((r) => r.passed).length}/
                {verification.rounds.length} round(s)
              </div>

              {verification.rounds.map((round, i) => (
                <div
                  key={i}
                  className={`p-3 rounded text-sm ${
                    round.passed
                      ? "bg-green-50 dark:bg-green-900/20"
                      : "bg-red-50 dark:bg-red-900/20"
                  }`}
                >
                  <div className="font-medium">
                    <span
                      className={
                        round.passed ? "text-green-600" : "text-red-600"
                      }
                    >
                      {round.passed ? "PASS" : "FAIL"}
                    </span>{" "}
                    {round.categoryName}
                  </div>
                  <div className="text-xs text-gray-500 font-mono mt-1">
                    seed: {round.seed.slice(0, 16)}...
                  </div>
                  <div className="mt-1 grid grid-cols-2 gap-2 text-xs">
                    <div>
                      <div className="font-medium text-gray-500">
                        Reconstructed:
                      </div>
                      {round.expected.map((w, j) => (
                        <div key={j}>
                          {w} (#{j + 1})
                        </div>
                      ))}
                    </div>
                    <div>
                      <div className="font-medium text-gray-500">On-chain:</div>
                      {round.actual.map((w, j) => (
                        <div key={j}>
                          {w} (#{j + 1})
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {logs.length > 0 && (
        <section className="p-4 border rounded-lg">
          <h2 className="text-lg font-semibold mb-2">Activity Log</h2>
          <div className="space-y-1 max-h-64 overflow-y-auto text-sm font-mono">
            {logs.map((log, i) => (
              <div key={i} className="flex gap-2">
                <span className="text-gray-400 shrink-0">
                  {new Date(log.timestamp).toLocaleTimeString()}
                </span>
                <span
                  className={
                    log.status === "success"
                      ? "text-green-500"
                      : log.status === "error"
                        ? "text-red-500"
                        : "text-yellow-500"
                  }
                >
                  [
                  {log.status === "success"
                    ? "OK"
                    : log.status === "error"
                      ? "ERR"
                      : "..."}
                  ]
                </span>
                <span>{log.action}</span>
                {log.detail && (
                  <span className="text-gray-500 truncate">{log.detail}</span>
                )}
                {log.txHash && (
                  <a
                    href={`${EXPLORER_BASE}/${log.txHash}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-blue-500 hover:underline shrink-0"
                  >
                    [tx]
                  </a>
                )}
              </div>
            ))}
          </div>
        </section>
      )}
    </main>
  );
}
