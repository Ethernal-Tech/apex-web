import {
  BridgeTransactionControllerClient,
  BridgeTransactionFilterDto,
  CreateBitcoinTransactionDto,
  CreateTransactionDto,
  LayerZeroTransferDto,
  SubmitBitcoinTransactionDto,
  TransactionControllerClient,
} from "@/swagger/apexBridgeApiService";

export const getAction = (id: number) => {
  const client = new BridgeTransactionControllerClient();
  return client.get(id);
};

export const getByTxHashAction = (originChain: string, txHash: string) => {
  const client = new BridgeTransactionControllerClient();
  return client.getByTxHash(originChain, txHash);
};

export const getAllFilteredAction = (body: BridgeTransactionFilterDto) => {
  const client = new BridgeTransactionControllerClient();
  return client.getAllFiltered(body);
};

export const createCardanoTransactionAction = (model: CreateTransactionDto) => {
  const client = new TransactionControllerClient();
  return client.createCardano(model);
};

export const getCardanoTransactionFeeAction = (model: CreateTransactionDto) => {
  const client = new TransactionControllerClient();
  return client.getCardanoTxFee(model);
};

export const createEthTransactionAction = (model: CreateTransactionDto) => {
  const client = new TransactionControllerClient();
  return client.createEth(model);
};

export const createSolanaTransactionAction = (model: CreateTransactionDto) => {
  const client = new TransactionControllerClient();
  return client.createSolana(model);
};

export const createBitcoinTransactionAction = (
  model: CreateBitcoinTransactionDto,
) => {
  const client = new TransactionControllerClient();
  return client.createBitcoin(model);
};

export const getBitcoinTransactionFeeAction = (
  model: CreateBitcoinTransactionDto,
) => {
  const client = new TransactionControllerClient();
  return client.getBitcoinTxFee(model);
};

export const submitBitcoinTransactionAction = (psbt: string) => {
  const client = new TransactionControllerClient();
  return client.submitBitcoin(new SubmitBitcoinTransactionDto({ psbt }));
};

export const layerZeroTransferAction = (model: LayerZeroTransferDto) => {
  const client = new TransactionControllerClient();
  return client.layerZeroTransfer(model);
};
