package response

import "strconv"

type BitcoinTransactionResponse struct {
	// Unsigned transaction as a PSBT, encoded as base64
	Psbt string `json:"psbt"`
	// Number of inputs. The sender address signs all of them
	InputCount int `json:"inputCount"`
	// Network fee, in satoshis
	TxFee string `json:"txFee"`
	// Fee rate the network fee is computed from, in sat/vB
	FeeRate float64 `json:"feeRate"`
} // @name BitcoinTransactionResponse

type BridgingBitcoinTransactionResponse struct {
	BtcTx BitcoinTransactionResponse `json:"btcTx"`
	// Bridging fee, in satoshis
	BridgingFee string `json:"bridgingFee"`
	// Operation fee, in satoshis
	OperationFee string `json:"operationFee"`
	// Amount the receiver gets, in satoshis. It can be up to 99 satoshis lower than requested, because
	// Cardano chains have 6 decimals
	Amount  string `json:"amount"`
	TokenID uint16 `json:"tokenID"`
} // @name BridgingBitcoinTransactionResponse

type CreateBitcoinBridgingTxFullResponse struct {
	BridgingTx BridgingBitcoinTransactionResponse `json:"bridgingTx"`
} // @name CreateBitcoinBridgingTxFullResponse

func NewCreateBitcoinBridgingTxFullResponse(
	btcTx BitcoinTransactionResponse, bridgingFee, operationFee, amount uint64, tokenID uint16,
) *CreateBitcoinBridgingTxFullResponse {
	return &CreateBitcoinBridgingTxFullResponse{
		BridgingTx: BridgingBitcoinTransactionResponse{
			BtcTx:        btcTx,
			BridgingFee:  strconv.FormatUint(bridgingFee, 10),
			OperationFee: strconv.FormatUint(operationFee, 10),
			Amount:       strconv.FormatUint(amount, 10),
			TokenID:      tokenID,
		},
	}
}

type SubmitBitcoinTxResponse struct {
	// Transaction hash
	TxHash string `json:"txHash"`
} // @name SubmitBitcoinTxResponse

type BitcoinAddressBalanceResponse struct {
	Chain   string `json:"chain"`
	Address string `json:"address"`
	// Confirmed balance in satoshis. Only confirmed funds can be bridged
	Amount string `json:"amount"`
	// Balance from transactions that are not confirmed yet, in satoshis
	PendingAmount string `json:"pendingAmount"`
} // @name BitcoinAddressBalanceResponse

type BitcoinTxConfirmationsResponse struct {
	// Number of blocks from the one that holds the transaction to the tip, 0 while it is not in a block
	Confirmations uint64 `json:"confirmations"`
} // @name BitcoinTxConfirmationsResponse
