package txindexer

import (
	"context"
	"errors"
	"path/filepath"
	"testing"

	btccommon "github.com/Ethernal-Tech/bitcoin-infrastructure/common"
	"github.com/Ethernal-Tech/bitcoin-infrastructure/provider"
	btcsendtx "github.com/Ethernal-Tech/bitcoin-infrastructure/sendtx"
	btcwallet "github.com/Ethernal-Tech/bitcoin-infrastructure/wallet"
	bitcointx "github.com/Ethernal-Tech/cardano-api/bitcoin"
	"github.com/Ethernal-Tech/cardano-api/common"
	"github.com/Ethernal-Tech/cardano-api/core"
	"github.com/btcsuite/btcd/chainhash/v2"
	"github.com/btcsuite/btcd/wire/v2"
	"github.com/hashicorp/go-hclog"
	"github.com/stretchr/testify/require"
)

const (
	testBtcBridgeAddr = "tb1p5cyxnuxmeuwuvkwfem96lqzszd02n6xdcjrs20cac6yqjjwudpxqp3mvzv"
	testBtcSenderAddr = "tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx"
	testBtcTip        = int64(1000)
)

// testBtcProvider holds the chain in memory. Methods the indexer does not use are not implemented
type testBtcProvider struct {
	provider.ITxProvider
	utxos  []provider.Utxo
	txs    map[chainhash.Hash]*wire.MsgTx
	getTxs int
}

func (p *testBtcProvider) GetTip(context.Context) (provider.Tip, error) {
	return provider.Tip{Height: testBtcTip}, nil
}

func (p *testBtcProvider) GetUtxos(context.Context, string) ([]provider.Utxo, error) {
	return p.utxos, nil
}

func (p *testBtcProvider) GetTx(_ context.Context, hash chainhash.Hash) (*wire.MsgTx, error) {
	p.getTxs++

	if tx, exists := p.txs[hash]; exists {
		return tx, nil
	}

	return nil, provider.ErrNotFound
}

func (p *testBtcProvider) add(tx *wire.MsgTx, height int64) chainhash.Hash {
	hash := tx.TxHash()
	p.txs[hash] = tx
	p.utxos = append(p.utxos, provider.Utxo{
		OutPoint:    wire.OutPoint{Hash: hash},
		Value:       tx.TxOut[0].Value,
		Confirmed:   height > 0,
		BlockHeight: height,
	})

	return hash
}

type btcIndexerTest struct {
	provider *testBtcProvider
	indexer  *bitcoinIndexer
	store    *BBoltStore
	funding  *wire.MsgTx
}

func newBtcIndexerTest(t *testing.T) *btcIndexerTest {
	t.Helper()

	store, err := NewBBoltStore(filepath.Join(t.TempDir(), "txs.db"))
	require.NoError(t, err)

	t.Cleanup(func() { _ = store.Close() })

	senderScript, err := btcwallet.PkScriptFromAddress(testBtcSenderAddr, btccommon.NetworkTestnet4)
	require.NoError(t, err)

	funding := wire.NewMsgTx(2)
	funding.AddTxOut(wire.NewTxOut(1_000_000, senderScript))

	txProvider := &testBtcProvider{txs: map[chainhash.Hash]*wire.MsgTx{funding.TxHash(): funding}}

	return &btcIndexerTest{
		provider: txProvider,
		store:    store,
		funding:  funding,
		indexer: newBitcoinIndexer(
			&core.BitcoinIndexerConfig{ChainID: common.ChainIDStrBitcoin, MaxBlockDepth: 100},
			&bitcointx.BitcoinChainConfig{Network: btccommon.NetworkTestnet4, TxProvider: txProvider},
			common.ChainIDConverter{3: common.ChainIDStrNexus},
			store,
			func(context.Context, string) ([]string, error) { return []string{testBtcBridgeAddr}, nil },
			func(string) (uint16, error) { return 20, nil },
			hclog.NewNullLogger(),
		),
	}
}

// deposit pays value to the bridging address. lockTime only makes the hash differ
func (bt *btcIndexerTest) deposit(t *testing.T, value int64, lockTime uint32, note *btcsendtx.Note) *wire.MsgTx {
	t.Helper()

	bridgeScript, err := btcwallet.PkScriptFromAddress(testBtcBridgeAddr, btccommon.NetworkTestnet4)
	require.NoError(t, err)

	tx := wire.NewMsgTx(2)
	tx.LockTime = lockTime
	tx.AddTxIn(wire.NewTxIn(wire.NewOutPoint(new(bt.funding.TxHash()), 0), nil, nil))
	tx.AddTxOut(wire.NewTxOut(value, bridgeScript))

	if note != nil {
		noteScript, err := btcsendtx.NoteScript(note)
		require.NoError(t, err)

		tx.AddTxOut(wire.NewTxOut(0, noteScript))
	}

	return tx
}

func (bt *btcIndexerTest) indexed(t *testing.T) []*BridgingTx {
	t.Helper()

	page, err := bt.store.GetBridgingTxs(0, 100)
	require.NoError(t, err)

	return page.Txs
}

func testBtcNote(t *testing.T) *btcsendtx.Note {
	t.Helper()

	receiver, err := bitcointx.ReceiverToNote(common.ChainIDStrNexus, "0x8F371EeFe210ad18a2Ce45d51B48E56aBa1a58A9")
	require.NoError(t, err)

	return &btcsendtx.Note{
		Type: btcsendtx.TypeBridge, DestChainID: 3, Receiver: receiver, BridgingFee: 2000, OperationFee: 500,
	}
}

func TestBitcoinIndexer_DepositFromMempoolToBlock(t *testing.T) {
	bt := newBtcIndexerTest(t)
	hash := bt.provider.add(bt.deposit(t, 52_500, 0, testBtcNote(t)), 0)

	require.NoError(t, bt.indexer.poll(context.Background()))

	txs := bt.indexed(t)
	require.Len(t, txs, 1)

	indexedAt := txs[0].IndexedAt
	expected := &BridgingTx{
		Seq:                1,
		OriginChainID:      common.ChainIDStrBitcoin,
		TxHash:             hash.String(),
		DestinationChainID: common.ChainIDStrNexus,
		SenderAddr:         testBtcSenderAddr,
		Receivers: []BridgingTxReceiver{
			{Address: "0x8F371EeFe210ad18a2Ce45d51B48E56aBa1a58A9", Amount: "50000", TokenID: 20},
		},
		BridgingFee:  "2000",
		OperationFee: "500",
		Value:        "52500",
		BlockNumber:  uint64(testBtcTip + 1),
		IndexedAt:    indexedAt,
	}
	require.Equal(t, expected, txs[0])

	// nothing is read again while nothing changes
	calls := bt.provider.getTxs
	require.NoError(t, bt.indexer.poll(context.Background()))
	require.Equal(t, calls, bt.provider.getTxs)

	// the same tx in a block keeps its sequence number
	bt.provider.utxos[0].Confirmed = true
	bt.provider.utxos[0].BlockHeight = testBtcTip
	expected.BlockNumber = uint64(testBtcTip)

	require.NoError(t, bt.indexer.poll(context.Background()))
	require.Equal(t, []*BridgingTx{expected}, bt.indexed(t))

	position, err := bt.indexer.latestPosition()
	require.NoError(t, err)
	require.Equal(t, uint64(testBtcTip), position)

	// spent by a batch
	bt.provider.utxos = nil

	require.NoError(t, bt.indexer.poll(context.Background()))
	require.Empty(t, bt.indexer.processed)
	require.Len(t, bt.indexed(t), 1)
}

func TestBitcoinIndexer_IgnoresOtherTxs(t *testing.T) {
	bt := newBtcIndexerTest(t)

	fund := testBtcNote(t)
	fund.Type = btcsendtx.TypeFund

	unknownChain := testBtcNote(t)
	unknownChain.DestChainID = 99

	bt.provider.add(bt.deposit(t, 50_000, 0, nil), testBtcTip)           // change of a batch
	bt.provider.add(bt.deposit(t, 50_000, 0, fund), testBtcTip)          // hot wallet top-up
	bt.provider.add(bt.deposit(t, 50_000, 0, unknownChain), testBtcTip)  // not a chain of the bridge
	bt.provider.add(bt.deposit(t, 2_000, 0, testBtcNote(t)), testBtcTip) // fees leave nothing to bridge
	bt.provider.add(bt.deposit(t, 50_000, 1, testBtcNote(t)), testBtcTip-101)

	require.NoError(t, bt.indexer.poll(context.Background()))
	require.Empty(t, bt.indexed(t))
	require.Len(t, bt.indexer.processed, 4, "all but the old deposit, which is not even read")
}

func TestBitcoinIndexer_RetriesFailedTx(t *testing.T) {
	bt := newBtcIndexerTest(t)

	failing := bt.provider.add(bt.deposit(t, 50_000, 1, testBtcNote(t)), testBtcTip)
	good := bt.provider.add(bt.deposit(t, 60_000, 2, testBtcNote(t)), testBtcTip)

	failingTx := bt.provider.txs[failing]
	delete(bt.provider.txs, failing)

	err := bt.indexer.poll(context.Background())
	require.ErrorIs(t, err, provider.ErrNotFound)
	require.Len(t, bt.indexed(t), 1)
	require.Equal(t, good.String(), bt.indexed(t)[0].TxHash)

	bt.provider.txs[failing] = failingTx

	require.NoError(t, bt.indexer.poll(context.Background()))
	require.Len(t, bt.indexed(t), 2)

	bt.indexer.getAddresses = func(context.Context, string) ([]string, error) { return nil, errors.New("oracle") }

	require.ErrorContains(t, bt.indexer.poll(context.Background()), "could not retrieve bridging addresses")
}
