package txindexer

import (
	"context"
	"errors"
	"fmt"
	"strconv"
	"sync/atomic"
	"time"

	btccommon "github.com/Ethernal-Tech/bitcoin-infrastructure/common"
	"github.com/Ethernal-Tech/bitcoin-infrastructure/provider"
	btcsendtx "github.com/Ethernal-Tech/bitcoin-infrastructure/sendtx"
	btcwallet "github.com/Ethernal-Tech/bitcoin-infrastructure/wallet"
	bitcointx "github.com/Ethernal-Tech/cardano-api/bitcoin"
	"github.com/Ethernal-Tech/cardano-api/common"
	"github.com/Ethernal-Tech/cardano-api/core"
	"github.com/btcsuite/btcd/chainhash/v2"
	"github.com/hashicorp/go-hclog"
)

// errNotBitcoinDeposit marks a tx that will never be a bridging request, as opposed to a failed lookup
var errNotBitcoinDeposit = errors.New("not a bitcoin deposit")

// CurrencyIDResolver returns token ID of the chain's currency
type CurrencyIDResolver func(chainID string) (uint16, error)

// bitcoinIndexer finds deposits among the unspent outputs of the bridging addresses, which it reads
// periodically from a public REST API, so no Bitcoin node is needed.
//
// A deposit can not be missed that way while the indexer runs: it is seen already in the mempool, and the
// bridge spends it only after it is confirmed and processed, which takes far longer than one poll.
//
// A deposit replaced by its sender (RBF) is a new tx with a new hash, so it is indexed as another bridging tx.
type bitcoinIndexer struct {
	config       *core.BitcoinIndexerConfig
	network      btccommon.Network
	txProvider   provider.ITxProvider
	chainIDs     common.ChainIDConverter
	txsStore     BridgingTxsStore
	getAddresses BridgingAddressesProvider
	getCurrency  CurrencyIDResolver
	logger       hclog.Logger

	// block height (0 in the mempool) at which each tx with an unspent output was last processed
	processed map[chainhash.Hash]int64
	tipHeight atomic.Uint64
}

func newBitcoinIndexer(
	config *core.BitcoinIndexerConfig, chainSpecific *bitcointx.BitcoinChainConfig,
	chainIDs common.ChainIDConverter, txsStore BridgingTxsStore,
	getAddresses BridgingAddressesProvider, getCurrency CurrencyIDResolver, logger hclog.Logger,
) *bitcoinIndexer {
	return &bitcoinIndexer{
		config:       config,
		network:      chainSpecific.Network,
		txProvider:   chainSpecific.TxProvider,
		chainIDs:     chainIDs,
		txsStore:     txsStore,
		getAddresses: getAddresses,
		getCurrency:  getCurrency,
		logger:       logger,
		processed:    map[chainhash.Hash]int64{},
	}
}

func (bi *bitcoinIndexer) Start(ctx context.Context) {
	for {
		if err := bi.poll(ctx); err != nil && ctx.Err() == nil {
			bi.logger.Error("Failed to index bitcoin deposits", "chain", bi.config.ChainID, "err", err)
		}

		select {
		case <-ctx.Done():
			return
		case <-time.After(bi.config.PollInterval):
		}
	}
}

func (bi *bitcoinIndexer) latestPosition() (uint64, error) {
	return bi.tipHeight.Load(), nil
}

// poll processes the outputs that are new or were moved to another block since the last poll. An error with
// one tx does not stop the others, that tx is tried again in the next poll
func (bi *bitcoinIndexer) poll(ctx context.Context) error {
	addresses, err := bi.getAddresses(ctx, bi.config.ChainID)
	if err != nil {
		return fmt.Errorf("could not retrieve bridging addresses: %w", err)
	}

	bridgeScripts := make([][]byte, len(addresses))

	for i, addr := range addresses {
		if bridgeScripts[i], err = btcwallet.PkScriptFromAddress(addr, bi.network); err != nil {
			return fmt.Errorf("invalid bridging address: %w", err)
		}
	}

	tip, err := bi.txProvider.GetTip(ctx)
	if err != nil {
		return fmt.Errorf("could not get tip: %w", err)
	}

	var (
		errs    []error
		unspent = map[chainhash.Hash]struct{}{}
	)

	for _, addr := range addresses {
		utxos, err := bi.txProvider.GetUtxos(ctx, addr)
		if err != nil {
			return fmt.Errorf("could not get utxos of the bridging address: %w", err)
		}

		for _, utxo := range utxos {
			hash := utxo.OutPoint.Hash
			unspent[hash] = struct{}{}

			if height, exists := bi.processed[hash]; exists && height == utxo.BlockHeight {
				continue
			}

			// older deposits were indexed long ago, or their retention period has already passed
			if utxo.Confirmed && utxo.BlockHeight+bi.config.MaxBlockDepth < tip.Height {
				continue
			}

			if err := bi.processTx(ctx, utxo, tip.Height, bridgeScripts); err != nil {
				if ctx.Err() != nil {
					return ctx.Err()
				}

				errs = append(errs, fmt.Errorf("tx %s: %w", hash, err))

				continue
			}

			bi.processed[hash] = utxo.BlockHeight
		}
	}

	for hash := range bi.processed {
		if _, exists := unspent[hash]; !exists {
			delete(bi.processed, hash)
		}
	}

	bi.tipHeight.Store(uint64(tip.Height)) //nolint:gosec

	return errors.Join(errs...)
}

func (bi *bitcoinIndexer) processTx(
	ctx context.Context, utxo provider.Utxo, tipHeight int64, bridgeScripts [][]byte,
) error {
	bridgingTx, err := bi.toBridgingTx(ctx, utxo.OutPoint.Hash, bridgeScripts)
	if errors.Is(err, errNotBitcoinDeposit) {
		// e.g. change of a batch
		bi.logger.Debug("Tx to bridging address is not a bridging request",
			"chain", bi.config.ChainID, "hash", utxo.OutPoint.Hash, "err", err)

		return nil
	} else if err != nil {
		return err
	}

	// a tx in the mempool can be included in the next block at the earliest
	blockNumber := tipHeight + 1
	if utxo.Confirmed {
		blockNumber = utxo.BlockHeight
	}

	bridgingTx.BlockNumber = uint64(blockNumber) //nolint:gosec

	if err := bi.txsStore.AddBridgingTxs([]*BridgingTx{bridgingTx}); err != nil {
		return fmt.Errorf("could not save bridging tx: %w", err)
	}

	bi.logger.Info("New bridging tx", "chain", bi.config.ChainID, "hash", bridgingTx.TxHash,
		"confirmed", utxo.Confirmed, "block", blockNumber)

	return nil
}

func (bi *bitcoinIndexer) toBridgingTx(
	ctx context.Context, hash chainhash.Hash, bridgeScripts [][]byte,
) (*BridgingTx, error) {
	tx, err := bi.txProvider.GetTx(ctx, hash)
	if err != nil {
		return nil, fmt.Errorf("could not get tx: %w", err)
	}

	deposit, err := btcsendtx.ParseDeposit(tx, bridgeScripts, nil)
	if err != nil {
		return nil, fmt.Errorf("%w: %w", errNotBitcoinDeposit, err)
	}

	if deposit.Note.Type != btcsendtx.TypeBridge {
		return nil, fmt.Errorf("%w: note type is %s", errNotBitcoinDeposit, deposit.Note.Type)
	}

	dstChainID, err := bi.chainIDs.ToChainIDStr(deposit.Note.DestChainID)
	if err != nil {
		return nil, fmt.Errorf("%w: %w", errNotBitcoinDeposit, err)
	}

	receiverAddr, err := bitcointx.ReceiverFromNote(dstChainID, deposit.Note.Receiver)
	if err != nil {
		return nil, fmt.Errorf("%w: %w", errNotBitcoinDeposit, err)
	}

	currencyID, err := bi.getCurrency(bi.config.ChainID)
	if err != nil {
		return nil, err
	}

	// the sender is not in the note, it is the owner of the first input
	prevOut := tx.TxIn[0].PreviousOutPoint

	prevTx, err := bi.txProvider.GetTx(ctx, prevOut.Hash)
	if err != nil {
		return nil, fmt.Errorf("could not get tx of the first input: %w", err)
	}

	if int(prevOut.Index) >= len(prevTx.TxOut) {
		return nil, fmt.Errorf("tx %s has no output %d", prevOut.Hash, prevOut.Index)
	}

	return &BridgingTx{
		OriginChainID:      bi.config.ChainID,
		TxHash:             hash.String(),
		DestinationChainID: dstChainID,
		SenderAddr:         bitcointx.AddressFromScript(prevTx.TxOut[prevOut.Index].PkScript, bi.network),
		Receivers: []BridgingTxReceiver{{
			Address: receiverAddr,
			Amount:  strconv.FormatInt(deposit.BridgedAmount, 10),
			TokenID: currencyID,
		}},
		BridgingFee:  strconv.FormatUint(deposit.Note.BridgingFee, 10),
		OperationFee: strconv.FormatUint(deposit.Note.OperationFee, 10),
		Value:        strconv.FormatInt(deposit.Value, 10),
	}, nil
}
