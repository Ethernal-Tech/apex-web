package request

import (
	cardanowallet "github.com/Ethernal-Tech/cardano-infrastructure/wallet"
)

type CreateBridgingTxTransactionRequest struct {
	// Receiver address
	Addr string `json:"addr" validate:"required"`
	// Amount to be bridged
	Amount uint64 `json:"amount" validate:"required"`
	// Token ID to be bridged
	TokenID uint16 `json:"tokenID"`
} // @name CreateBridgingTxTransactionRequest

type UtxoRequest struct {
	// Transaction hash
	Hash string `json:"hash"`
	// Output index of UTXO
	Index uint32 `json:"index"`
} // @name UtxoRequest

type CreateBridgingTxRequest struct {
	// Address that initiates the bridging request on the source chain
	SenderAddr string `json:"senderAddr" validate:"required"`
	// Policy Script for address that initiates the bridging request on the source chain (multisig support)
	SenderAddrPolicyScript *cardanowallet.PolicyScript `json:"senderAddrPolicyScript"`
	// Source chain ID
	SourceChainID string `json:"sourceChainId" validate:"required"`
	// Destination chain ID
	DestinationChainID string `json:"destinationChainId" validate:"required"`
	// Array of transactions requested by the sender
	Transactions []CreateBridgingTxTransactionRequest `json:"transactions" validate:"required"`
	// Fee covering the submission of the transaction on the destination chain, expressed in Lovelace
	BridgingFee uint64 `json:"bridgingFee"`
	// Fee covering the operational cost of processing the bridging request, expressed in Lovelace
	OperationFee uint64 `json:"operationFee"`
	// Key used to enable caching of spent UTXOs
	UTXOCacheKey string `json:"utxoCacheKey"`
	// Specifies the UTXO to skip during transaction creation on the source chain
	SkipUtxos []UtxoRequest `json:"skipUtxos"`
} // @name CreateBridgingTxRequest

type CreateSolanaBridgingTxRequest struct {
	SenderAddr string `json:"senderAddr" validate:"required"`
	// Source chain ID
	SourceChainID string `json:"sourceChainId" validate:"required"`
	// Destination chain ID
	DestinationChainID string `json:"destinationChainId" validate:"required"`
	// Array of transactions requested by the sender
	Transactions []CreateBridgingTxTransactionRequest `json:"transactions" validate:"required"`
	// Fee covering the submission of the transaction on the destination chain, expressed in SOL
	BridgingFee uint64 `json:"bridgingFee"`
	// Fee covering the operational cost of processing the bridging request, expressed in SOL
	OperationFee uint64 `json:"operationFee"`
} // @name CreateSolanaBridgingTxRequest

func (r CreateSolanaBridgingTxRequest) ToCreateBridgingTxRequest() CreateBridgingTxRequest {
	return CreateBridgingTxRequest{
		SenderAddr:         r.SenderAddr,
		SourceChainID:      r.SourceChainID,
		DestinationChainID: r.DestinationChainID,
		Transactions:       r.Transactions,
		BridgingFee:        r.BridgingFee,
		OperationFee:       r.OperationFee,
	}
}

type CreateBitcoinBridgingTxRequest struct {
	// Address that pays and gets the change. For wallets with separate addresses it is the payment address
	SenderAddr string `json:"senderAddr" validate:"required"`
	// Public key of the sender address in hex, as the wallet returns it. Required for P2SH addresses, used for
	// taproot ones
	SenderPublicKey string `json:"senderPublicKey"`
	// Source chain ID
	SourceChainID string `json:"sourceChainId" validate:"required"`
	// Destination chain ID
	DestinationChainID string `json:"destinationChainId" validate:"required"`
	// The transaction requested by the sender. A Bitcoin deposit has exactly one receiver
	Transactions []CreateBridgingTxTransactionRequest `json:"transactions" validate:"required"`
	// Fee covering the submission of the transaction on the destination chain, expressed in satoshis
	BridgingFee uint64 `json:"bridgingFee"`
	// Fee covering the operational cost of processing the bridging request, expressed in satoshis
	OperationFee uint64 `json:"operationFee"`
	// UTXOs of the sender that must not be spent, such as those that carry inscriptions or runes
	SkipUtxos []UtxoRequest `json:"skipUtxos"`
} // @name CreateBitcoinBridgingTxRequest

type SubmitBitcoinTxRequest struct {
	// Bitcoin chain ID
	ChainID string `json:"chainId" validate:"required"`
	// PSBT signed by the sender's wallet, encoded as base64 or hex
	Psbt string `json:"psbt" validate:"required"`
} // @name SubmitBitcoinTxRequest
