/* eslint-disable @typescript-eslint/no-explicit-any */
import { layerZeroTransferAction } from "@/lib/api/transaction";
import {
  CreateTransactionDto,
  CreateCardanoTransactionResponseDto,
  CreateSolanaTransactionFullResponseDto,
  ChainEnum,
  LayerZeroTransferResponseDto,
  LayerZeroTransferDto,
  TxTypeEnum,
  CreateEthTransactionFullResponseDto,
} from "@/swagger/apexBridgeApiService";
import { ErrorResponse, tryCatchJsonByAction } from "@/lib/fetchUtils";
import { formatUserError } from "@/lib/formatUserError";
import walletHandler from "@/lib/wallet/cardanoWallet";
import evmWalletHandler from "@/lib/wallet/evmWallet";
import { Transaction } from "web3-types";
import { toApexBridgeName, toLayerZeroChainName } from "@/lib/bridging/mode";
import type { ISettingsState } from "@/lib/api/settings";
import { longRetryOptions, retry } from "@/lib/wallet/utils";
type SendTransactionOptions = {
  checkRevertBeforeSending?: boolean;
};
import type { UpdateSubmitLoadingState } from "@/lib/bridging/statusUtils";
import { validateSubmitTxInputs } from "@/lib/bridging/validate";
import { captureAndThrowError, captureException } from "@/lib/wallet/errors";
import { isDeterministicEvmError } from "@/lib/wallet/evmErrors";
import { getCurrencyID } from "@/lib/tokens";
import {
  createPendingBridgeTx,
  type PendingBridgeTx,
} from "@/lib/bridging/pendingTx";
import solWalletHandler from "@/lib/wallet/solWallet";
import { waitForSolanaConfirmation } from "@/lib/bridging/solanaConfirm";
import { hasCurrencyToken, TEMPO_FEE_MANAGER_ADDRESS } from "@/lib/tempo";
import { ERC20_MIN_ABI, TEMPO_FEE_MANAGER_ABI } from "@/lib/wallet/abi";
import {
  resolveTempoFeeToken,
  tempoRequiredFee,
} from "@/lib/wallet/tempoFeeToken";

type TxDetailsOptions = {
  feePercMult: bigint;
  gasLimitPercMult: bigint;
  fixedGasLimit: bigint | undefined;
  minTipCap: bigint;
  maxTipCap: bigint | undefined;
};

const TX_SUCCESS = BigInt(1);

const waitForEvmReceipt = async (txHash: string) =>
  retry(
    async () => {
      const receipt = await evmWalletHandler.getTransactionReceipt(txHash);
      if (!receipt) {
        throw new Error("Receipt not available yet");
      }

      return receipt;
    },
    longRetryOptions.retryCnt,
    longRetryOptions.waitTime,
  );

const defaultTxDetailsOptions: TxDetailsOptions = {
  // Max Fee = (2 * Base Fee) + Max Priority Fee https://www.blocknative.com/blog/eip-1559-fees
  feePercMult: BigInt(200),
  gasLimitPercMult: BigInt(180),
  fixedGasLimit: undefined,
  minTipCap: BigInt(2000000000), // 2 gwei
  maxTipCap: undefined,
};

const chainTxDetailsOverrides: Partial<
  Record<ChainEnum, Partial<TxDetailsOptions>>
> = {
  [ChainEnum.Polygon]: {
    minTipCap: BigInt(25000000000), // 25 gwei
  },
  // Tempo's node suggests a 1 wei tip; its fee history has outlier rewards
  // about 30x the base fee, which would make users overpay.
  [ChainEnum.Tempo]: {
    minTipCap: BigInt(1),
    maxTipCap: BigInt(1),
  },
};

const getTxDetailsOptions = (chain: ChainEnum): TxDetailsOptions => ({
  ...defaultTxDetailsOptions,
  ...chainTxDetailsOverrides[chain],
});

/**
 * Submits an EVM tx through the wallet and waits for its receipt. If the wallet
 * fails to return the receipt after the tx hash is known, the receipt is polled directly.
 */
const submitEvmTxAndWaitForReceipt = async (
  tx: Transaction,
  opts: SendTransactionOptions | undefined,
  updateLoadingState: (newState: UpdateSubmitLoadingState) => void,
) => {
  let resolvedTxHash: string | undefined;
  const onTxHash = (txHash: any) => {
    resolvedTxHash = txHash.toString();

    updateLoadingState({
      content: "Waiting for transaction receipt...",
      txHash: resolvedTxHash,
    });
  };

  const submitPromise = evmWalletHandler.submitTx(tx, opts);
  submitPromise.on("transactionHash", onTxHash);

  try {
    return await submitPromise.catch(async (error: unknown) => {
      if (!resolvedTxHash) {
        throw error;
      }

      console.warn("Wallet receipt fetch failed, polling directly:", error);
      return waitForEvmReceipt(resolvedTxHash);
    });
  } finally {
    submitPromise.off("transactionHash", onTxHash);
  }
};

// An account's first transaction costs about 271k gas on Tempo, more than an
// approval or a withdraw; used per transaction where Tempo cannot estimate.
const TEMPO_TX_GAS = BigInt(300_000);

/**
 * The first transaction of a request is sent with its estimate scaled by
 * `gasLimitPercMult`, and the node needs balance >= gas limit * max fee for
 * it. The pre-check is sized for that limit, taking TEMPO_TX_GAS as the estimate.
 */
const tempoFirstTxGasLimit = (txOpts: TxDetailsOptions) =>
  (TEMPO_TX_GAS * txOpts.gasLimitPercMult) / BigInt(100);

const resolveTempoFeeTokenFor = (user: string, requiredFee: bigint) =>
  resolveTempoFeeToken(
    {
      userTokens: (account) =>
        evmWalletHandler.callContract<string>(
          TEMPO_FEE_MANAGER_ABI,
          TEMPO_FEE_MANAGER_ADDRESS,
          "userTokens",
          [account],
        ),
      balanceOf: async (token, account) =>
        BigInt(
          await evmWalletHandler.callContract<bigint>(
            ERC20_MIN_ABI,
            token,
            "balanceOf",
            [account],
          ),
        ),
    },
    user,
    requiredFee,
  );

/**
 * Makes sure Tempo can charge the network fee before the first transaction of
 * a bridge request. When the account has no fee token preference and neither
 * fallback token can pay, the user first sets the bridge currency token as
 * the preference (that transaction is itself paid in the currency token).
 */
const ensureTempoFeeToken = async (
  user: string,
  currencyToken: string | undefined,
  txOpts: TxDetailsOptions,
  updateLoadingState: (newState: UpdateSubmitLoadingState) => void,
) => {
  // Tempo rejects eth_estimateGas when no fee token can pay, so the check
  // runs before any estimate, with a fixed gas limit and the current max fee.
  const { maxFeePerGas } = await populateLondonTxDetails({}, txOpts);
  const result = await resolveTempoFeeTokenFor(
    user,
    tempoRequiredFee(tempoFirstTxGasLimit(txOpts), BigInt(maxFeePerGas as any)),
  );

  if (result.kind === "ok") return;

  // expected user conditions, not worth reporting to Sentry
  if (result.kind === "insufficient") {
    throw new Error(
      `Your Tempo fee token ${result.token} cannot pay the network fee (need ≈ $${formatFeeTokenAmount(result.requiredFee)}). Top it up and try again.`,
    );
  }

  if (!currencyToken) {
    throw new Error(
      "No stablecoin to pay the network fee, and the bridge currency token is unknown.",
    );
  }

  // a fixed gas limit: estimating would be rejected, as no fee token can pay
  const setUserTokenTx = await populateTxDetailsWithRetry(
    {
      from: user,
      to: TEMPO_FEE_MANAGER_ADDRESS,
      value: "0",
      data: evmWalletHandler.encodeCall(
        TEMPO_FEE_MANAGER_ABI,
        TEMPO_FEE_MANAGER_ADDRESS,
        "setUserToken",
        [currencyToken],
      ),
      gas: TEMPO_TX_GAS,
    },
    TxTypeEnum.London,
    txOpts,
  );

  updateLoadingState({
    content:
      "Setting the stablecoin you pay bridge fees in as your Tempo network fee token. This is a permanent preference of your account; confirm it in your wallet...",
  });

  const receipt = await evmWalletHandler.submitTx(setUserTokenTx);
  if (receipt.status !== TX_SUCCESS) {
    captureAndThrowError(
      "Setting the network fee token has failed. Please try again.",
      "submitTx.ts",
      "ensureTempoFeeToken",
    );
  }
};

const formatFeeTokenAmount = (units: bigint): string => {
  const fraction = (units % 1_000_000n)
    .toString()
    .padStart(6, "0")
    .replace(/0+$/, "");
  return `${units / 1_000_000n}${fraction ? `.${fraction}` : ""}`;
};

export const signAndSubmitCardanoTx = async (
  values: CreateTransactionDto,
  createResponse: CreateCardanoTransactionResponseDto,
  updateLoadingState: (newState: UpdateSubmitLoadingState) => void,
): Promise<PendingBridgeTx> => {
  if (!walletHandler.checkWallet()) {
    captureAndThrowError(
      "Wallet not connected.",
      "submitTx.ts",
      "signAndSubmitCardanoTx",
    );
  }

  const amount =
    BigInt(createResponse.bridgingFee || "0") +
    BigInt(createResponse.operationFee || "0") +
    BigInt(createResponse.amount || "0");

  const nativeToken =
    createResponse.nativeTokenAmount &&
    createResponse.nativeTokenAmount.length > 0
      ? createResponse.nativeTokenAmount[0]
      : undefined;

  const nativeTokenAmount = BigInt(nativeToken?.amount || "0");
  const tokenID = nativeTokenAmount > BigInt(0) ? nativeToken!.tokenID : 0;

  updateLoadingState({ content: "Signing the transaction..." });

  const signedTxRaw = await walletHandler.signTx(createResponse.txRaw);

  updateLoadingState({
    content: "Submitting the transaction...",
    txHash: createResponse.txHash,
  });

  try {
    await walletHandler.submitTx(signedTxRaw);
  } catch (err) {
    console.error("Cardano wallet submitTx failed:", err);

    captureAndThrowError(
      formatUserError(
        err,
        "Transaction could not be submitted. Please try again.",
      ),
      "submitTx.ts",
      "signAndSubmitCardanoTx",
    );
  }

  return createPendingBridgeTx({
    originChain: values.originChain as unknown as ChainEnum,
    destinationChain: values.destinationChain as unknown as ChainEnum,
    txHash: createResponse.txHash,
    senderAddress: values.senderAddress,
    receiverAddress: values.destinationAddress,
    amount,
    nativeTokenAmount,
    tokenID,
    isLayerZero: false,
  });
};

export const signAndSubmitEthTx = async (
  values: CreateTransactionDto,
  createResponse: CreateEthTransactionFullResponseDto,
  updateLoadingState: (newState: UpdateSubmitLoadingState) => void,
  /** Gateway currency token of the origin chain, set for chains without a native coin. */
  currencyToken?: string,
): Promise<PendingBridgeTx> => {
  if (!evmWalletHandler.checkWallet()) {
    captureAndThrowError(
      "Wallet not connected.",
      "submitTx.ts",
      "signAndSubmitEthTx",
    );
  }

  const originChain = values.originChain as unknown as ChainEnum;
  const txOpts = getTxDetailsOptions(originChain);

  const { approvalTxs } = createResponse;
  if (hasCurrencyToken(originChain)) {
    await ensureTempoFeeToken(
      values.senderAddress,
      currencyToken,
      txOpts,
      updateLoadingState,
    );
  }

  for (const [i, approvalTx] of approvalTxs.entries()) {
    console.log("processing eth approval tx...");
    const tx: Transaction = await populateTxDetailsWithRetry(
      approvalTx,
      TxTypeEnum.London,
      txOpts,
    );

    updateLoadingState({
      content:
        approvalTxs.length > 1
          ? `Signing and submitting approval transaction ${i + 1} of ${approvalTxs.length}...`
          : "Signing and submitting the approval transaction...",
    });

    console.log("submitting eth approval tx...", tx);
    const receipt = await evmWalletHandler.submitTx(tx);
    if (receipt.status !== TX_SUCCESS) {
      captureAndThrowError(
        "approval transaction has failed. receipt status unsuccessful",
        "submitTx.ts",
        "signAndSubmitEthTx",
      );
    }

    console.log("eth approval tx has been submitted");
  }

  const tx: Transaction = await populateTxDetailsWithRetry(
    createResponse.bridgingTx.ethTx,
    TxTypeEnum.London,
    txOpts,
  );

  updateLoadingState({
    content: "Signing and submitting the bridging transaction...",
  });

  console.log("submitting eth tx...", tx);

  const receipt = await submitEvmTxAndWaitForReceipt(
    tx,
    undefined,
    updateLoadingState,
  );

  if (receipt.status !== TX_SUCCESS) {
    captureAndThrowError(
      "Transaction could not be submitted. Please try again.",
      "submitTx.ts",
      "signAndSubmitEthTx",
    );
  }

  const tokenAmount = BigInt(createResponse.bridgingTx.tokenAmount || "0");

  return createPendingBridgeTx({
    originChain,
    destinationChain: values.destinationChain as unknown as ChainEnum,
    txHash: receipt.transactionHash.toString(),
    senderAddress: values.senderAddress,
    receiverAddress: values.destinationAddress,
    amount: hasCurrencyToken(originChain)
      ? // no native coin: the Gateway pulls the fees and currency instead of a value
        BigInt(createResponse.bridgingTx.bridgingFee || "0") +
        BigInt(createResponse.bridgingTx.operationFee || "0") +
        (tokenAmount > BigInt(0) ? BigInt(0) : BigInt(values.amount))
      : BigInt(createResponse.bridgingTx.ethTx.value || "0"),
    nativeTokenAmount: tokenAmount,
    tokenID: tokenAmount > BigInt(0) ? createResponse.bridgingTx.tokenID : 0,
    isLayerZero: false,
  });
};

export const signAndSubmitSolanaTx = async (
  values: CreateTransactionDto,
  createResponse: CreateSolanaTransactionFullResponseDto,
  updateLoadingState: (newState: UpdateSubmitLoadingState) => void,
): Promise<PendingBridgeTx> => {
  if (!solWalletHandler.checkWallet()) {
    captureAndThrowError(
      "Wallet not connected.",
      "submitTx.ts",
      "signAndSubmitSolanaTx",
    );
  }

  const txRaw = createResponse.bridgingTx?.solTx?.txRaw;
  const lastValidBlockHeight =
    createResponse.bridgingTx?.solTx?.lastValidBlockHeight;
  if (!txRaw || !lastValidBlockHeight) {
    captureAndThrowError(
      "Missing Solana txRaw or lastValidBlockHeight in create response.",
      "submitTx.ts",
      "signAndSubmitSolanaTx",
    );
  }

  updateLoadingState({
    content: "Signing and submitting the bridging transaction...",
  });

  const signature = await solWalletHandler.signAndSendTransaction(txRaw);

  updateLoadingState({
    content: "Waiting for the transaction to be confirmed...",
  });

  await waitForSolanaConfirmation({
    chain: values.originChain,
    signature,
    lastValidBlockHeight,
  });

  const bridgingFee = BigInt(createResponse.bridgingTx.bridgingFee || "0");
  const operationFee = BigInt(createResponse.bridgingTx.operationFee || "0");
  const tokenAmount = BigInt(createResponse.bridgingTx.tokenAmount || "0");
  const isSplTokenBridge = tokenAmount > BigInt(0);
  const bridgedCurrencyAmount = isSplTokenBridge
    ? BigInt(0)
    : BigInt(values.amount || "0");

  return createPendingBridgeTx({
    originChain: values.originChain as unknown as ChainEnum,
    destinationChain: values.destinationChain as unknown as ChainEnum,
    txHash: signature,
    senderAddress: values.senderAddress,
    receiverAddress: values.destinationAddress,
    amount: bridgingFee + operationFee + bridgedCurrencyAmount,
    nativeTokenAmount: isSplTokenBridge ? tokenAmount : BigInt(0),
    tokenID: isSplTokenBridge ? createResponse.bridgingTx.tokenID : 0,
    isLayerZero: false,
  });
};

export const signAndSubmitLayerZeroTx = async (
  settings: ISettingsState,
  account: string,
  txType: TxTypeEnum,
  receiverAddr: string,
  createResponse: LayerZeroTransferResponseDto,
  tokenID: number,
  updateLoadingState: (newState: UpdateSubmitLoadingState) => void,
): Promise<PendingBridgeTx> => {
  if (!evmWalletHandler.checkWallet()) {
    captureAndThrowError(
      "Wallet not connected.",
      "submitTx.ts",
      "signAndSubmitLayerZeroTx",
    );
  }

  const originalSrcChain = toApexBridgeName(createResponse.dstChainName);
  const originalDstChain = toApexBridgeName(
    createResponse.metadata.properties.dstChainName,
  );

  const { transactionData } = createResponse;
  const opts: SendTransactionOptions = {
    checkRevertBeforeSending: false,
  };

  const txOpts = getTxDetailsOptions(originalSrcChain);

  if (transactionData.approvalTransaction) {
    console.log("processing layer zero approval tx...");
    const tx: Transaction = await populateTxDetailsWithRetry(
      {
        from: account,
        ...transactionData.transactionData.approvalTransaction,
      },
      txType,
      txOpts,
    );

    updateLoadingState({
      content: "Signing and submitting the approval transaction...",
    });

    console.log("submitting layer zero approval tx...", tx);
    const receipt = await evmWalletHandler.submitTx(tx, opts);
    if (receipt.status !== TX_SUCCESS) {
      captureAndThrowError(
        "approval transaction has failed. receipt status unsuccessful",
        "submitTx.ts",
        "signAndSubmitLayerZeroTx",
      );
    }

    console.log("layer zero approval tx has been submitted");
  }

  console.log("processing layer zero send tx...");
  const sendTx: Transaction = await populateTxDetailsWithRetry(
    {
      from: account,
      ...transactionData.populatedTransaction,
    },
    txType,
    txOpts,
  );

  updateLoadingState({
    content: "Signing and submitting the bridging transaction...",
  });

  console.log("submitting layer zero send tx...", sendTx);

  const receipt = await submitEvmTxAndWaitForReceipt(
    sendTx,
    opts,
    updateLoadingState,
  );

  if (receipt.status !== TX_SUCCESS) {
    captureAndThrowError(
      "Transaction could not be submitted. Please try again.",
      "submitTx.ts",
      "signAndSubmitLayerZeroTx",
    );
  }

  console.log("layer zero send tx has been submitted", sendTx.value);

  const isCurrency = tokenID === getCurrencyID(settings, originalSrcChain);
  // the bridged amount, as recorded from LayerZero scan. The rest of the tx value
  // is the LayerZero fee, which is not bridged
  const bridgedAmount = createResponse.metadata.properties.amount || "0";

  return createPendingBridgeTx({
    originChain: originalSrcChain,
    destinationChain: originalDstChain,
    txHash: receipt.transactionHash.toString(),
    senderAddress: account,
    receiverAddress: receiverAddr,
    amount: isCurrency ? bridgedAmount : BigInt(0),
    nativeTokenAmount: isCurrency ? BigInt(0) : bridgedAmount,
    tokenID: isCurrency ? 0 : tokenID,
    isLayerZero: true,
  });
};

export const populateTxDetails = async (
  tx: Transaction,
  txType: TxTypeEnum,
  opts: TxDetailsOptions = defaultTxDetailsOptions,
): Promise<Transaction> => {
  const response = { ...tx };

  if (!tx.gas) {
    if (opts.fixedGasLimit) {
      response.gas = opts.fixedGasLimit;
      response.gasLimit = response.gas;
      console.log(
        "gas for the transaction has been set to default value",
        opts.fixedGasLimit,
      );
    } else {
      console.log("estimating gas for the transaction");
      const gasLimit = await evmWalletHandler.estimateGas(tx);
      console.log("gas for the transaction has been estimated", gasLimit);
      response.gas = (gasLimit * opts.gasLimitPercMult) / BigInt(100);
      response.gasLimit = response.gas;
    }
  }

  return txType === TxTypeEnum.London
    ? populateLondonTxDetails(response, opts)
    : populateLegacyTxDetails(response, opts);
};

/**
 * populateTxDetails with retries for transient RPC failures. Reverts and
 * insufficient funds are thrown right away since retrying won't fix them.
 */
const populateTxDetailsWithRetry = (
  tx: Transaction,
  txType: TxTypeEnum,
  opts: TxDetailsOptions,
): Promise<Transaction> =>
  retry(
    () => populateTxDetails(tx, txType, opts),
    longRetryOptions.retryCnt,
    longRetryOptions.waitTime,
    (err) => !isDeterministicEvmError(err),
  );

const populateLegacyTxDetails = async (
  tx: Transaction,
  opts: TxDetailsOptions,
) => {
  console.log("retrieving gas price (legacy tx)");
  const gasPrice = await evmWalletHandler.getGasPrice();
  console.log("gas price (legacy tx) has been retrieved", gasPrice);
  tx.gasPrice = (gasPrice * opts.feePercMult) / BigInt(100);

  return tx;
};

const populateLondonTxDetails = async (
  tx: Transaction,
  opts: TxDetailsOptions,
) => {
  console.log("retrieving fee history for calculating tx fee");
  const feeHistory = await evmWalletHandler.getFeeHistory(5, "latest", [90]); // give 90% tip

  const baseFeePerGasList = feeHistory.baseFeePerGas as unknown as bigint[];
  if (!baseFeePerGasList) {
    captureAndThrowError(
      "feeHistory.baseFeePerGas not defined",
      "submitTx.ts",
      "populateLondonTxDetails",
    );
  }

  const baseFee =
    baseFeePerGasList.reduce((a, b) => a + b, BigInt(0)) /
    BigInt(baseFeePerGasList.length);
  let tipCap =
    feeHistory.reward.reduce((a, b) => a + BigInt(b[0]), BigInt(0)) /
    BigInt(feeHistory.reward.length);
  if (tipCap < opts.minTipCap) {
    tipCap = opts.minTipCap;
  }
  if (opts.maxTipCap !== undefined && tipCap > opts.maxTipCap) {
    tipCap = opts.maxTipCap;
  }

  console.log(
    "fee history for calculating tx fee has been retrieved",
    "tipCap",
    tipCap,
    "baseFee",
    baseFee,
  );

  tx.maxPriorityFeePerGas = tipCap;
  tx.maxFeePerGas = (baseFee * opts.feePercMult) / BigInt(100) + tipCap;

  return tx;
};

/**
 * Upper bound of the network fee of a Tempo bridge request, in the fee token's
 * 6-decimal units: the approvals, the bridging tx and, only when no fee token
 * can pay yet, the setUserToken tx. Tempo rejects eth_estimateGas while no fee
 * token can pay, so each tx uses a fixed gas limit. `paidInCurrency` tells
 * whether the fee is charged in the bridge currency token (the account's
 * preference, or the one it is about to set).
 */
export const estimateTempoWalletFee = async (
  chain: ChainEnum,
  user: string,
  currencyToken: string | undefined,
  approvalCount: number,
): Promise<{ fee: bigint; paidInCurrency: boolean }> => {
  const txOpts = getTxDetailsOptions(chain);
  const { maxFeePerGas } = await populateLondonTxDetails({}, txOpts);
  const maxFee = BigInt(maxFeePerGas as any);

  const result = await resolveTempoFeeTokenFor(
    user,
    tempoRequiredFee(tempoFirstTxGasLimit(txOpts), maxFee),
  );
  const needsSetUserToken = result.kind === "needsSetUserToken";
  const txCount = approvalCount + 1 + (needsSetUserToken ? 1 : 0);

  return {
    fee: tempoRequiredFee(TEMPO_TX_GAS * BigInt(txCount), maxFee),
    paidInCurrency:
      needsSetUserToken ||
      result.token.toLowerCase() === currencyToken?.toLowerCase(),
  };
};

export const estimateEthTxFee = async (
  tx: Transaction,
  txType: TxTypeEnum,
  opts: TxDetailsOptions = defaultTxDetailsOptions,
): Promise<bigint> => {
  if (!evmWalletHandler.checkWallet()) {
    captureAndThrowError(
      "Wallet not connected.",
      "submitTx.ts",
      "estimateEthTxFee",
    );
  }

  if (!tx.gas || (!tx.gasPrice && !tx.maxFeePerGas)) {
    tx = await populateTxDetails(tx, txType, opts);
  }

  const gasLimit = BigInt(tx.gas!);
  if (tx.maxFeePerGas) {
    return BigInt(tx.maxFeePerGas) * gasLimit;
  }

  return BigInt(tx.gasPrice!) * gasLimit;
};

export const getLayerZeroTransferResponse = async function (
  settings: ISettingsState,
  srcChain: ChainEnum,
  dstChain: ChainEnum,
  fromAddr: string,
  toAddr: string,
  amount: string,
  tokenID: number,
): Promise<LayerZeroTransferResponseDto> {
  const validationErr = validateSubmitTxInputs(
    settings,
    srcChain,
    dstChain,
    toAddr,
    amount,
    tokenID,
  );
  if (validationErr) {
    captureAndThrowError(
      validationErr,
      "submitTx.ts",
      "getLayerZeroTransferResponse",
    );
  }

  const originChainSetting = settings.layerZeroChains[srcChain];

  if (!originChainSetting)
    captureAndThrowError(
      `No LayerZero config for ${srcChain}`,
      "submitTx.ts",
      "getLayerZeroTransferResponse",
    );

  const createTxDto = new LayerZeroTransferDto({
    srcChainName: toLayerZeroChainName(srcChain),
    dstChainName: toLayerZeroChainName(dstChain),
    oftAddress: originChainSetting.oftAddress,
    from: fromAddr,
    to: toAddr,
    validate: false,
    amount: amount,
  });

  const bindedCreateAction = layerZeroTransferAction.bind(null, createTxDto);
  const createResponse = await tryCatchJsonByAction(bindedCreateAction, false);
  if (createResponse instanceof ErrorResponse) {
    captureAndThrowError(
      createResponse.err,
      "submitTx.ts",
      "getLayerZeroTransferResponse",
    );
  }

  console.log("layer zero transfer response", createResponse);

  return createResponse;
};
