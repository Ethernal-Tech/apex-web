/* eslint-disable @typescript-eslint/no-explicit-any */
import {
  layerZeroTransferAction,
  submitBitcoinTransactionAction,
} from "@/lib/api/transaction";
import {
  ApiException,
  CreateTransactionDto,
  CreateBitcoinTransactionFullResponseDto,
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
import { longRetryOptions, retry, shortRetryOptions } from "@/lib/wallet/utils";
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
import btcWalletHandler from "@/lib/wallet/btcWallet";
import solWalletHandler from "@/lib/wallet/solWallet";
import { waitForSolanaConfirmation } from "@/lib/bridging/solanaConfirm";

type TxDetailsOptions = {
  feePercMult: bigint;
  gasLimitPercMult: bigint;
  fixedGasLimit: bigint | undefined;
  minTipCap: bigint;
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
};

const chainTxDetailsOverrides: Partial<
  Record<ChainEnum, Partial<TxDetailsOptions>>
> = {
  [ChainEnum.Polygon]: {
    minTipCap: BigInt(25000000000), // 25 gwei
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

  const { approvalTx } = createResponse;
  if (approvalTx) {
    console.log("processing eth approval tx...");
    const tx: Transaction = await populateTxDetailsWithRetry(
      approvalTx,
      TxTypeEnum.London,
      txOpts,
    );

    updateLoadingState({
      content: "Signing and submitting the approval transaction...",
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
    amount: BigInt(createResponse.bridgingTx.ethTx.value || "0"),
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

const BITCOIN_SUBMIT_TRIES = 5;
export const BITCOIN_SUBMIT_UNKNOWN_MESSAGE =
  "The bridge did not answer, so the transaction may have been sent. Move the same funds again to send the same transaction: it can not be paid twice.";
export const BITCOIN_SUBMIT_CHECK_MESSAGE =
  "The transaction was refused now, but may have been sent before. Check your wallet's history before you try again.";
export const BITCOIN_FEE_CHANGED_MESSAGE =
  "The Bitcoin network fee went up. Check the new fee and try again.";

type SignedBitcoinDeposit = {
  psbt: string;
  createResponse: CreateBitcoinTransactionFullResponseDto;
};

/**
 * Deposits that got no answer. Moving the same funds again sends the same tx,
 * since a new one would spend other coins and could be a second deposit.
 */
const unansweredDeposits = new Map<string, SignedBitcoinDeposit>();

const depositKey = (values: CreateTransactionDto) =>
  [
    values.senderAddress,
    values.destinationChain,
    values.destinationAddress,
    values.amount,
    values.tokenID,
  ].join("|");

/**
 * Broadcasting the same tx again is not an error, so a lost answer is asked for
 * again. Only a 400 is a refusal, and only if no earlier try may have been
 * broadcast.
 */
const submitBitcoinTx = async (
  values: CreateTransactionDto,
  { psbt, createResponse }: SignedBitcoinDeposit,
): Promise<PendingBridgeTx> => {
  const key = depositKey(values);
  let mayBeSent = unansweredDeposits.has(key);
  let refused = false;
  unansweredDeposits.set(key, { psbt, createResponse });

  const response = await tryCatchJsonByAction(
    () =>
      retry(
        () => submitBitcoinTransactionAction(psbt),
        BITCOIN_SUBMIT_TRIES,
        shortRetryOptions.waitTime,
        (e) => {
          refused =
            ApiException.isApiException(e) &&
            (e as ApiException).status === 400;
          mayBeSent ||= !refused;
          return !refused;
        },
      ),
    false,
  );
  if (response instanceof ErrorResponse) {
    if (refused) unansweredDeposits.delete(key);
    captureAndThrowError(
      !refused
        ? BITCOIN_SUBMIT_UNKNOWN_MESSAGE
        : mayBeSent
          ? BITCOIN_SUBMIT_CHECK_MESSAGE
          : response.err,
      "submitTx.ts",
      "submitBitcoinTx",
    );
  }
  unansweredDeposits.delete(key);

  // not confirmed yet: that takes about an hour, which the transaction page shows
  const { amount, bridgingFee, operationFee } = createResponse.bridgingTx;
  return createPendingBridgeTx({
    originChain: values.originChain as unknown as ChainEnum,
    destinationChain: values.destinationChain as unknown as ChainEnum,
    txHash: response.txHash,
    senderAddress: values.senderAddress,
    receiverAddress: values.destinationAddress,
    amount:
      BigInt(amount || "0") +
      BigInt(bridgingFee || "0") +
      BigInt(operationFee || "0"),
    nativeTokenAmount: BigInt(0),
    tokenID: 0,
    isLayerZero: false,
  });
};

/** Sends a deposit that got no answer once more; undefined if there is none. */
export const resendBitcoinTx = async (
  values: CreateTransactionDto,
): Promise<PendingBridgeTx | undefined> => {
  const deposit = unansweredDeposits.get(depositKey(values));
  return deposit && submitBitcoinTx(values, deposit);
};

export const signAndSubmitBitcoinTx = async (
  values: CreateTransactionDto,
  createResponse: CreateBitcoinTransactionFullResponseDto,
  shownNetworkFee: string | undefined,
  updateLoadingState: (newState: UpdateSubmitLoadingState) => void,
): Promise<PendingBridgeTx> => {
  const { btcTx } = createResponse.bridgingTx;
  if (!btcTx?.psbt || !btcTx.inputCount) {
    captureAndThrowError(
      "Missing Bitcoin psbt or inputCount in create response.",
      "submitTx.ts",
      "signAndSubmitBitcoinTx",
    );
  }

  // The fee is fixed when the tx is created, not when the form showed it. Half
  // as much again is allowed, because the fee rate moves all the time.
  if (
    BigInt(btcTx.txFee || "0") * BigInt(2) >
    BigInt(shownNetworkFee || "0") * BigInt(3)
  ) {
    captureAndThrowError(
      BITCOIN_FEE_CHANGED_MESSAGE,
      "submitTx.ts",
      "signAndSubmitBitcoinTx",
    );
  }

  updateLoadingState({ content: "Signing the bridging transaction..." });
  await btcWalletHandler.checkActiveAddress(values.senderAddress);
  const psbt = await btcWalletHandler.signPsbt(btcTx.psbt, btcTx.inputCount);

  updateLoadingState({ content: "Submitting the bridging transaction..." });
  return submitBitcoinTx(values, { psbt, createResponse });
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
