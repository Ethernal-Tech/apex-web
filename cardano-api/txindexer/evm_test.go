package txindexer

import (
	"errors"
	"math/big"
	"testing"
	"time"

	"github.com/Ethernal-Tech/cardano-api/core"
	"github.com/Ethernal-Tech/ethgo"
	goEthCommon "github.com/ethereum/go-ethereum/common"
	"github.com/hashicorp/go-hclog"
	"github.com/stretchr/testify/require"
)

type testReceiver struct {
	Receiver string
	Amount   *big.Int
	TokenId  uint16
}

type testReactorReceiver struct {
	Receiver string
	Amount   *big.Int
}

func TestEvmLogSubscriber_Withdraw(t *testing.T) {
	events, err := getEvmEvents()
	require.NoError(t, err)

	sender := goEthCommon.HexToAddress("0x1111111111111111111111111111111111111111")
	gateway := ethgo.HexToAddress("0x2222222222222222222222222222222222222222")

	skylineData, err := events.abi.Events["Withdraw"].Inputs.Pack(
		uint8(2), sender,
		[]testReceiver{{Receiver: "addr_test1receiver", Amount: big.NewInt(1000), TokenId: 4}},
		big.NewInt(30), big.NewInt(7), big.NewInt(1037))
	require.NoError(t, err)

	reactorData, err := events.abi.Events["WithdrawReactor"].Inputs.Pack(
		uint8(1), sender,
		[]testReactorReceiver{{Receiver: "addr_test1receiver", Amount: big.NewInt(500)}},
		big.NewInt(30), big.NewInt(530))
	require.NoError(t, err)

	store := newTestStore(t)
	subscriber := &evmLogSubscriber{
		config: &core.EvmIndexerConfig{
			ChainID: "nexus", GatewayAddress: gateway.String(), TTLBlockNumberInc: 50,
		},
		events:      events,
		chainIDs:    ChainIDConverter{1: "prime", 2: "vector"},
		txsStore:    store,
		gatewayAddr: gateway,
		logger:      hclog.NewNullLogger(),
	}

	logs := []*ethgo.Log{
		{
			Address: gateway, Topics: []ethgo.Hash{events.withdrawID}, Data: skylineData,
			BlockNumber: 100, BlockHash: ethgo.Hash{1}, TransactionHash: ethgo.Hash{0xaa},
		},
		{
			Address: gateway, Topics: []ethgo.Hash{events.withdrawReactorID}, Data: reactorData,
			BlockNumber: 101, BlockHash: ethgo.Hash{2}, TransactionHash: ethgo.Hash{0xbb},
		},
		// unparsable log is skipped
		{
			Address: gateway, Topics: []ethgo.Hash{events.withdrawID}, Data: []byte{1, 2, 3},
			BlockNumber: 102, BlockHash: ethgo.Hash{3}, TransactionHash: ethgo.Hash{0xcc},
		},
	}

	for _, log := range logs {
		require.NoError(t, subscriber.AddLog(nil, log))
	}

	page, err := store.GetBridgingTxs(0, 10)
	require.NoError(t, err)
	require.Len(t, page.Txs, 2)

	require.Equal(t, &BridgingTx{
		Seq:                1,
		OriginChainID:      "nexus",
		TxHash:             ethgo.Hash{0xaa}.String(),
		DestinationChainID: "vector",
		SenderAddr:         sender.Hex(),
		Receivers:          []BridgingTxReceiver{{Address: "addr_test1receiver", Amount: "1000", TokenID: 4}},
		BridgingFee:        "30",
		OperationFee:       "7",
		Value:              "1037",
		BlockNumber:        100,
		BlockHash:          ethgo.Hash{1}.String(),
		TTL:                150,
		IndexedAt:          page.Txs[0].IndexedAt,
	}, page.Txs[0])

	require.Equal(t, "prime", page.Txs[1].DestinationChainID)
	require.Equal(t, []BridgingTxReceiver{{Address: "addr_test1receiver", Amount: "500"}}, page.Txs[1].Receivers)
	require.Equal(t, "0", page.Txs[1].OperationFee)
	require.Equal(t, "530", page.Txs[1].Value)
}

func TestEvmLogSubscriber_Withdraw_SixDecimalChain(t *testing.T) {
	events, err := getEvmEvents()
	require.NoError(t, err)

	sender := goEthCommon.HexToAddress("0x1111111111111111111111111111111111111111")
	gateway := ethgo.HexToAddress("0x2222222222222222222222222222222222222222")
	token := ethgo.HexToAddress("0x3333333333333333333333333333333333333333")
	feeManager := ethgo.HexToAddress("0xfeEC000000000000000000000000000000000000")
	transferID := ethgo.Hash(goEthCommon.HexToHash(
		"0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef"))

	withdrawData, err := events.abi.Events["Withdraw"].Inputs.Pack(
		uint8(13), sender,
		[]testReceiver{{Receiver: "addr_test1receiver", Amount: big.NewInt(1_500_000), TokenId: 1}},
		big.NewInt(300_000), big.NewInt(70_000), big.NewInt(1_870_000))
	require.NoError(t, err)

	transferData := make([]byte, 32)
	big.NewInt(1_870_000).FillBytes(transferData)

	store := newTestStore(t)
	subscriber := &evmLogSubscriber{
		config: &core.EvmIndexerConfig{
			ChainID: "tempo", GatewayAddress: gateway.String(), TTLBlockNumberInc: 50,
		},
		events:      events,
		chainIDs:    ChainIDConverter{13: "tempo"},
		txsStore:    store,
		gatewayAddr: gateway,
		logger:      hclog.NewNullLogger(),
	}

	txHash := ethgo.Hash{0xaa}
	logs := []*ethgo.Log{
		// fee payment in the same tx, emitted by the token and not by the gateway
		{
			Address: token,
			Topics: []ethgo.Hash{
				transferID, ethgo.BytesToHash(sender.Bytes()), ethgo.BytesToHash(feeManager.Bytes()),
			},
			Data: transferData, BlockNumber: 100, BlockHash: ethgo.Hash{1}, TransactionHash: txHash,
		},
		{
			Address: gateway, Topics: []ethgo.Hash{events.withdrawID}, Data: withdrawData,
			BlockNumber: 100, BlockHash: ethgo.Hash{1}, TransactionHash: txHash,
		},
	}

	for _, log := range logs {
		require.NoError(t, subscriber.AddLog(nil, log))
	}

	page, err := store.GetBridgingTxs(0, 10)
	require.NoError(t, err)
	require.Len(t, page.Txs, 1)

	tx := page.Txs[0]
	require.Equal(t, "tempo", tx.OriginChainID)
	require.Equal(t, "tempo", tx.DestinationChainID)
	require.Equal(t, []BridgingTxReceiver{{Address: "addr_test1receiver", Amount: "1500000", TokenID: 1}}, tx.Receivers)
	require.Equal(t, "300000", tx.BridgingFee)
	require.Equal(t, "70000", tx.OperationFee)
	require.Equal(t, "1870000", tx.Value)
}

type testEventTrackerStore struct {
	lastProcessed uint64
}

func (s *testEventTrackerStore) GetLastProcessedBlock() (uint64, error) { return s.lastProcessed, nil }
func (s *testEventTrackerStore) InsertLastProcessedBlock(b uint64) error {
	s.lastProcessed = b

	return nil
}
func (s *testEventTrackerStore) InsertLogs([]*ethgo.Log) error { return nil }
func (s *testEventTrackerStore) GetLogsByBlockNumber(uint64) ([]*ethgo.Log, error) {
	return nil, nil
}
func (s *testEventTrackerStore) GetLog(uint64, uint64) (*ethgo.Log, error) { return nil, nil }
func (s *testEventTrackerStore) GetAllLogs() ([]*ethgo.Log, error)         { return nil, nil }

func TestEvmRescanStore(t *testing.T) {
	inner := &testEventTrackerStore{lastProcessed: 1000}
	finalized, finalizedErr := uint64(900), error(nil)

	store := &evmRescanStore{
		EventTrackerStore: inner,
		config: &core.EvmIndexerConfig{
			ChainID:                    "nexus",
			RescanConfirmationStrategy: "finalized",
			RescanInterval:             time.Hour,
			RescanMaxBlocks:            50,
		},
		getSafeNum: func() (uint64, error) { return finalized, finalizedErr },
		logger:     hclog.NewNullLogger(),
	}

	// rescan right after start, bounded by rescanMaxBlocks
	for range 2 {
		block, err := store.GetLastProcessedBlock()
		require.NoError(t, err)
		require.Equal(t, uint64(950), block)
	}

	require.NoError(t, store.InsertLastProcessedBlock(1010))

	block, err := store.GetLastProcessedBlock()
	require.NoError(t, err)
	require.Equal(t, uint64(1010), block)

	// next rescan uses finalized block when it is within bounds
	store.nextRescan = time.Time{}
	finalized = 990

	block, err = store.GetLastProcessedBlock()
	require.NoError(t, err)
	require.Equal(t, uint64(990), block)

	// failure to get the finalized block skips the rescan
	require.NoError(t, store.InsertLastProcessedBlock(1020))

	store.nextRescan = time.Time{}
	finalizedErr = errors.New("rpc error")

	block, err = store.GetLastProcessedBlock()
	require.NoError(t, err)
	require.Equal(t, uint64(1020), block)

	// numBlockConfirmations strategy
	store.config.RescanConfirmationStrategy = "numBlockConfirmations"
	store.config.RescanNumBlockConfirmations = 10
	store.nextRescan = time.Time{}

	block, err = store.GetLastProcessedBlock()
	require.NoError(t, err)
	require.Equal(t, uint64(1010), block)
}
