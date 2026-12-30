package controllers

import (
	"bytes"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"math/big"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	btccommon "github.com/Ethernal-Tech/bitcoin-infrastructure/common"
	btcsendtx "github.com/Ethernal-Tech/bitcoin-infrastructure/sendtx"
	btcwallet "github.com/Ethernal-Tech/bitcoin-infrastructure/wallet"
	commonRequest "github.com/Ethernal-Tech/cardano-api/api/model/common/request"
	"github.com/Ethernal-Tech/cardano-api/api/model/common/response"
	bitcointx "github.com/Ethernal-Tech/cardano-api/bitcoin"
	"github.com/Ethernal-Tech/cardano-api/common"
	"github.com/Ethernal-Tech/cardano-api/core"
	"github.com/btcsuite/btcd/address/v2"
	"github.com/btcsuite/btcd/btcec/v2"
	"github.com/btcsuite/btcd/btcec/v2/schnorr"
	"github.com/btcsuite/btcd/psbt/v2"
	"github.com/btcsuite/btcd/txscript/v2"
	"github.com/btcsuite/btcd/wire/v2"
	"github.com/hashicorp/go-hclog"
	"github.com/stretchr/testify/require"
)

const (
	testBtcBridgeAddr     = "tb1p5cyxnuxmeuwuvkwfem96lqzszd02n6xdcjrs20cac6yqjjwudpxqp3mvzv"
	testBtcPayoutAddr     = "tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx"
	testBtcCardanoAddr    = "addr_test1wrz24vv4tvfqsywkxn36rv5zagys2d7euafcgt50gmpgqpq4ju9uv"
	testBtcFeeAddr        = "addr_test1wz3q8gnjsuyf7etplmcuw8rfusckmn5dmjwnhwdsap6savqcx8xg3"
	testBtcEvmAddr        = "0x8F371EeFe210ad18a2Ce45d51B48E56aBa1a58A9"
	testBtcByronAddr      = "37btjrVyb4KDXBNC4haBVPCrro8AQPHwvCMp3RFhhSVWwfFmZ6wwzSK6JK1hY6wHNmtrpTf1kdbva8TCneM2YsiXT7mrzT21EacHnPpz5YyUdj64na"
	testBtcSolanaAddr     = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM"
	testBtcTokenID        = uint16(20)
	testBtcWrappedID      = uint16(21)
	testBtcInvalidAddrErr = "invalid receiver address"
	testBtcUtxoHash       = "1111111111111111111111111111111111111111111111111111111111111111"
)

// testBtcAPI is an Esplora-style API with one funded address, and the oracle's bridging address endpoint
type testBtcAPI struct {
	utxos string
	// answer to /tx/:txid/status, 404 if empty
	txStatus    string
	tipHeight   int64
	broadcastFn func(rawTx string) (int, string)
}

func (api *testBtcAPI) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	switch {
	case strings.HasSuffix(r.URL.Path, "/GetAddressToBridgeTo"):
		_, _ = fmt.Fprintf(w, `{"chainID": "bitcoin", "address": "%s"}`, testBtcBridgeAddr)
	case strings.HasSuffix(r.URL.Path, "/utxo"):
		_, _ = io.WriteString(w, api.utxos)
	case r.URL.Path == "/blocks/tip/hash":
		_, _ = io.WriteString(w, testBtcUtxoHash)
	case r.URL.Path == "/blocks/tip/height":
		_, _ = fmt.Fprint(w, api.tipHeight)
	case r.URL.Path == "/fee-estimates":
		_, _ = io.WriteString(w, `{"1": 5, "6": 2, "144": 1}`)
	case r.URL.Path == "/tx":
		raw, _ := io.ReadAll(r.Body)
		status, body := api.broadcastFn(string(raw))

		w.WriteHeader(status)
		_, _ = io.WriteString(w, body)
	case strings.HasSuffix(r.URL.Path, "/status") && api.txStatus != "":
		_, _ = io.WriteString(w, api.txStatus)
	default:
		w.WriteHeader(http.StatusNotFound)
	}
}

type btcControllerTest struct {
	api        *testBtcAPI
	appConfig  *core.AppConfig
	key        *btcec.PrivateKey
	senderAddr string
	tx         *SkylineTxControllerImpl
	bitcoin    *BitcoinControllerImpl
}

func newBtcControllerTest(t *testing.T) *btcControllerTest {
	t.Helper()

	api := &testBtcAPI{utxos: fmt.Sprintf(`[
		{"txid": "%s", "vout": 0, "value": 200000, "status": {"confirmed": true, "block_height": 10}},
		{"txid": "%s", "vout": 1, "value": 70000, "status": {"confirmed": true, "block_height": 10}},
		{"txid": "%s", "vout": 2, "value": 5000, "status": {"confirmed": false}}
	]`, testBtcUtxoHash, testBtcUtxoHash, testBtcUtxoHash)}

	server := httptest.NewServer(api)
	t.Cleanup(server.Close)

	chainSpecific := &bitcointx.BitcoinChainConfig{
		Network: btccommon.NetworkTestnet4, APIURL: server.URL, APIRequestsPerSecond: 1000,
	}
	require.NoError(t, chainSpecific.Init(hclog.NewNullLogger()))

	key, err := btcec.NewPrivateKey()
	require.NoError(t, err)

	params, err := btccommon.NetworkTestnet4.Params()
	require.NoError(t, err)

	senderAddr, err := address.NewAddressTaproot(
		schnorr.SerializePubKey(txscript.ComputeTaprootKeyNoScript(key.PubKey())), params)
	require.NoError(t, err)

	wrapped := []core.TokenPair{{SourceTokenID: testBtcTokenID, DestinationTokenID: testBtcWrappedID}}
	unwrapped := []core.TokenPair{
		{SourceTokenID: testBtcWrappedID, DestinationTokenID: testBtcTokenID},
		{SourceTokenID: 1, DestinationTokenID: testBtcTokenID},
	}
	tokens := map[uint16]core.Token{1: {ChainSpecific: "lovelace"}, testBtcWrappedID: {ChainSpecific: "wrapped"}}

	appConfig := &core.AppConfig{
		RunMode: common.SkylineMode,
		CardanoChains: map[string]*core.CardanoChainConfig{
			common.ChainIDStrPrime: {
				ChainID: common.ChainIDStrPrime, IsEnabled: true,
				BridgingAddresses: core.BridgingAddresses{FeeAddress: testBtcFeeAddr},
			},
		},
		EthChains: map[string]*core.EthChainConfig{
			common.ChainIDStrNexus:   {ChainID: common.ChainIDStrNexus, IsEnabled: true},
			common.ChainIDStrPolygon: {ChainID: common.ChainIDStrPolygon, IsEnabled: false},
		},
		SolanaChains: map[string]*core.SolanaChainConfig{
			common.ChainIDStrSolana: {ChainID: common.ChainIDStrSolana, IsEnabled: true},
		},
		BitcoinChains: map[string]*core.BitcoinChainConfig{
			common.ChainIDStrBitcoin: {
				ChainID: common.ChainIDStrBitcoin, IsEnabled: true, ChainSpecific: chainSpecific,
			},
		},
		ChainIDs: common.ChainIDConverter{
			1: common.ChainIDStrPrime, 3: common.ChainIDStrNexus, 5: common.ChainIDStrPolygon,
			12: common.ChainIDStrSolana, 13: common.ChainIDStrBitcoin,
		},
		OracleAPI: core.OracleAPISettings{URL: server.URL},
		SkylineBridgingSettings: core.SkylineBridgingSettings{
			MinChainFeeForBridging: map[string]*big.Int{
				common.ChainIDStrBitcoin: big.NewInt(1000), common.ChainIDStrPrime: big.NewInt(1_000_000),
				common.ChainIDStrSolana: big.NewInt(1000),
			},
			MinChainFeeForBridgingTokens: map[string]uint64{common.ChainIDStrPrime: 1_000_000},
			MinOperationFee: map[string]*big.Int{
				common.ChainIDStrBitcoin: big.NewInt(300), common.ChainIDStrPrime: big.NewInt(0),
				common.ChainIDStrSolana: big.NewInt(0),
			},
			MinUtxoChainValue: map[string]uint64{common.ChainIDStrPrime: 1_000_000},
			MinColCoinsAllowedToBridge: map[string]*big.Int{
				common.ChainIDStrBitcoin: big.NewInt(1500),
				common.ChainIDStrPrime:   big.NewInt(20),
				common.ChainIDStrSolana:  big.NewInt(100),
				common.ChainIDStrNexus:   new(big.Int).Mul(big.NewInt(3000), big.NewInt(10_000_000_000)),
				common.ChainIDStrPolygon: big.NewInt(1),
			},
			MaxAmountAllowedToBridge:            "0",
			MaxTokenAmountAllowedToBridge:       "0",
			MaxReceiversPerBridgingRequest:      3,
			BitcoinMaxAmountAllowedToBridgeSats: map[string]uint64{common.ChainIDStrBitcoin: 150_000},
			DirectionConfig: map[string]core.DirectionConfig{
				common.ChainIDStrBitcoin: {
					Tokens: map[uint16]core.Token{testBtcTokenID: {ChainSpecific: bitcointx.CurrencyTokenName}},
					DestinationChain: map[string]core.TokenPairs{
						common.ChainIDStrPrime: wrapped, common.ChainIDStrNexus: wrapped,
						common.ChainIDStrPolygon: wrapped, common.ChainIDStrSolana: wrapped,
					},
				},
				common.ChainIDStrPrime: {
					Tokens: tokens, DestinationChain: map[string]core.TokenPairs{common.ChainIDStrBitcoin: unwrapped},
				},
				common.ChainIDStrSolana: {
					Tokens: tokens, DestinationChain: map[string]core.TokenPairs{common.ChainIDStrBitcoin: unwrapped},
				},
			},
		},
	}

	return &btcControllerTest{
		api:        api,
		appConfig:  appConfig,
		key:        key,
		senderAddr: senderAddr.EncodeAddress(),
		tx:         NewSkylineTxController(appConfig, hclog.NewNullLogger()),
		bitcoin:    NewBitcoinController(appConfig, hclog.NewNullLogger()),
	}
}

func (bt *btcControllerTest) request() commonRequest.CreateBitcoinBridgingTxRequest {
	return commonRequest.CreateBitcoinBridgingTxRequest{
		SenderAddr:         bt.senderAddr,
		SenderPublicKey:    hex.EncodeToString(schnorr.SerializePubKey(bt.key.PubKey())),
		SourceChainID:      common.ChainIDStrBitcoin,
		DestinationChainID: common.ChainIDStrPrime,
		Transactions: []commonRequest.CreateBridgingTxTransactionRequest{
			{Addr: testBtcCardanoAddr, Amount: 100_050},
		},
	}
}

func callHandler[T any](t *testing.T, handler http.HandlerFunc, target string, body any) (int, T, string) {
	t.Helper()

	raw, err := json.Marshal(body)
	require.NoError(t, err)

	recorder := httptest.NewRecorder()
	handler(recorder, httptest.NewRequest(http.MethodPost, target, bytes.NewReader(raw)))

	var (
		result T
		text   = recorder.Body.String()
	)

	require.NoError(t, json.Unmarshal([]byte(text), &result), text)

	return recorder.Code, result, text
}

func (bt *btcControllerTest) create(t *testing.T) *psbt.Packet {
	t.Helper()

	status, created, text := callHandler[response.CreateBitcoinBridgingTxFullResponse](
		t, bt.tx.createBitcoinBridgingTx, "/", bt.request())
	require.Equal(t, http.StatusOK, status, text)

	packet, err := psbt.NewFromRawBytes(strings.NewReader(created.BridgingTx.BtcTx.Psbt), true)
	require.NoError(t, err)

	return packet
}

// sign signs all inputs with the taproot key, as a wallet does
func (bt *btcControllerTest) sign(t *testing.T, packet *psbt.Packet) string {
	t.Helper()

	prevOuts := txscript.NewMultiPrevOutFetcher(nil)
	for i, in := range packet.UnsignedTx.TxIn {
		prevOuts.AddPrevOut(in.PreviousOutPoint, packet.Inputs[i].WitnessUtxo)
	}

	for i := range packet.Inputs {
		utxo := packet.Inputs[i].WitnessUtxo

		sig, err := txscript.RawTxInTaprootSignature(
			packet.UnsignedTx, txscript.NewTxSigHashes(packet.UnsignedTx, prevOuts), i,
			utxo.Value, utxo.PkScript, nil, txscript.SigHashDefault, bt.key)
		require.NoError(t, err)

		packet.Inputs[i].TaprootKeySpendSig = sig
	}

	encoded, err := packet.B64Encode()
	require.NoError(t, err)

	return encoded
}

func TestCreateBitcoinBridgingTx(t *testing.T) {
	bt := newBtcControllerTest(t)

	status, created, text := callHandler[response.CreateBitcoinBridgingTxFullResponse](
		t, bt.tx.createBitcoinBridgingTx, "/", bt.request())
	require.Equal(t, http.StatusOK, status, text)

	bridgingTx := created.BridgingTx
	require.Equal(t, "100000", bridgingTx.Amount, "rounded down to 6 decimals")
	require.Equal(t, "1000", bridgingTx.BridgingFee)
	require.Equal(t, "300", bridgingTx.OperationFee)
	require.Equal(t, testBtcTokenID, bridgingTx.TokenID)
	require.Equal(t, 1, bridgingTx.BtcTx.InputCount)
	require.InDelta(t, 2, bridgingTx.BtcTx.FeeRate, 0)

	packet, err := psbt.NewFromRawBytes(strings.NewReader(bridgingTx.BtcTx.Psbt), true)
	require.NoError(t, err)
	require.Equal(t, schnorr.SerializePubKey(bt.key.PubKey()), packet.Inputs[0].TaprootInternalKey)

	bridgeScript, err := btcwallet.PkScriptFromAddress(testBtcBridgeAddr, btccommon.NetworkTestnet4)
	require.NoError(t, err)

	// what the oracle reads from it
	deposit, err := btcsendtx.ParseDeposit(packet.UnsignedTx, [][]byte{bridgeScript}, nil)
	require.NoError(t, err)
	require.Equal(t, int64(101_300), deposit.Value)
	require.Equal(t, int64(100_000), deposit.BridgedAmount)
	require.Equal(t, uint8(1), deposit.Note.DestChainID)

	receiver, err := bitcointx.ReceiverFromNote(common.ChainIDStrPrime, deposit.Note.Receiver)
	require.NoError(t, err)
	require.Equal(t, testBtcCardanoAddr, receiver)

	// the fee endpoint agrees
	status, fee, text := callHandler[response.BridgingTxFeeResponse](
		t, bt.tx.getBitcoinBridgingTxFee, "/", bt.request())
	require.Equal(t, http.StatusOK, status, text)
	require.Equal(t, response.BridgingTxFeeResponse{
		Fee: bridgingTx.BtcTx.TxFee, BridgingFee: "1000", OperationFee: "300",
	}, fee)
}

func TestCreateBitcoinBridgingTx_SkipUtxos(t *testing.T) {
	bt := newBtcControllerTest(t)

	request := bt.request()
	request.SkipUtxos = []commonRequest.UtxoRequest{{Hash: testBtcUtxoHash, Index: 0}}

	// only 70 000 confirmed satoshis are left
	status, errResponse, _ := callHandler[response.ErrorResponse](t, bt.tx.createBitcoinBridgingTx, "/", request)
	require.Equal(t, http.StatusBadRequest, status)
	require.Equal(t, errNotEnoughBitcoinFunds.Error(), errResponse.Err)

	request.Transactions[0].Amount = 60_000

	status, _, text := callHandler[response.CreateBitcoinBridgingTxFullResponse](
		t, bt.tx.createBitcoinBridgingTx, "/", request)
	require.Equal(t, http.StatusOK, status, text)

	request.SkipUtxos[0].Hash = "zz"

	status, errResponse, _ = callHandler[response.ErrorResponse](t, bt.tx.createBitcoinBridgingTx, "/", request)
	require.Equal(t, http.StatusBadRequest, status)
	require.Contains(t, errResponse.Err, "invalid hash in skipUtxos")
}

func TestValidateBitcoinRequest(t *testing.T) {
	type request = commonRequest.CreateBitcoinBridgingTxRequest

	to := func(chainID, addr string, amount uint64) func(*request, *core.AppConfig) {
		return func(r *request, _ *core.AppConfig) {
			r.DestinationChainID = chainID
			r.Transactions[0].Addr = addr
			r.Transactions[0].Amount = amount
		}
	}

	testCases := []struct {
		name   string
		change func(r *request, cfg *core.AppConfig)
		err    string
	}{
		{"evm destination", to(common.ChainIDStrNexus, testBtcEvmAddr, 3000), ""},
		{"evm below destination minimum", to(common.ChainIDStrNexus, testBtcEvmAddr, 2999), "below minimum value"},
		{"evm zero address", to(common.ChainIDStrNexus, common.EthZeroAddr, 3000), "zero address"},
		{"evm invalid address", to(common.ChainIDStrNexus, testBtcCardanoAddr, 3000), testBtcInvalidAddrErr},
		{"solana destination", to(common.ChainIDStrSolana, testBtcSolanaAddr, 1500), ""},
		{"solana invalid address", to(common.ChainIDStrSolana, testBtcEvmAddr, 1500), testBtcInvalidAddrErr},
		{"cardano below minimum after rounding", to(common.ChainIDStrPrime, testBtcCardanoAddr, 1999), "below minimum value"},
		{"cardano minimum", to(common.ChainIDStrPrime, testBtcCardanoAddr, 2000), ""},
		{"cardano fee address", to(common.ChainIDStrPrime, testBtcFeeAddr, 5000), "fee address"},
		{"cardano invalid address", to(common.ChainIDStrPrime, testBtcEvmAddr, 5000), testBtcInvalidAddrErr},
		{"cardano byron address", to(common.ChainIDStrPrime, testBtcByronAddr, 5000), testBtcInvalidAddrErr},
		{"cardano upper case address", to(
			common.ChainIDStrPrime, strings.ToUpper(testBtcCardanoAddr), 5000), testBtcInvalidAddrErr},
		{"disabled destination", to(common.ChainIDStrPolygon, testBtcEvmAddr, 5000), "destination chain not registered"},
		{"bitcoin destination", to(common.ChainIDStrBitcoin, testBtcPayoutAddr, 5000), "no bridging path"},
		{"source is not bitcoin", func(r *request, _ *core.AppConfig) {
			r.SourceChainID = common.ChainIDStrPrime
		}, "origin chain not registered"},
		{"invalid sender", func(r *request, _ *core.AppConfig) { r.SenderAddr = "tb1" }, "invalid sender address"},
		{"no receivers", func(r *request, _ *core.AppConfig) { r.Transactions = nil }, "exactly one receiver"},
		{"two receivers", func(r *request, _ *core.AppConfig) {
			r.Transactions = append(r.Transactions, r.Transactions[0])
		}, "exactly one receiver"},
		{"other token", func(r *request, _ *core.AppConfig) {
			r.Transactions[0].TokenID = testBtcWrappedID
		}, "only the currency can be bridged"},
		{"low bridging fee", func(r *request, _ *core.AppConfig) { r.BridgingFee = 999 }, "bridging fee is less"},
		{"low operation fee", func(r *request, _ *core.AppConfig) { r.OperationFee = 299 }, "operation fee is less"},
		{"fee above the note limit", func(r *request, _ *core.AppConfig) {
			r.BridgingFee = btcsendtx.MaxFee + 1
		}, "fee is greater than maximum"},
		{"at the limit with fees", to(common.ChainIDStrPrime, testBtcCardanoAddr, 148_700), ""},
		{"above the limit with fees", to(common.ChainIDStrPrime, testBtcCardanoAddr, 148_800), "greater than maximum allowed"},
		{"above the shared limit", func(_ *request, cfg *core.AppConfig) {
			cfg.SkylineBridgingSettings.MaxAmountAllowedToBridge = "1012999999999999"
		}, "greater than maximum allowed"},
		{"no limit configured", func(_ *request, cfg *core.AppConfig) {
			cfg.SkylineBridgingSettings.BitcoinMaxAmountAllowedToBridgeSats = nil
		}, "no maximum amount"},
	}

	for _, tc := range testCases {
		t.Run(tc.name, func(t *testing.T) {
			bt := newBtcControllerTest(t)
			req := bt.request()

			tc.change(&req, bt.appConfig)

			_, err := bt.tx.validateAndFillOutBitcoinRequest(&req)
			if tc.err == "" {
				require.NoError(t, err)
			} else {
				require.ErrorContains(t, err, tc.err)
			}
		})
	}
}

func TestValidateRequest_BitcoinDestination(t *testing.T) {
	const (
		prime  = common.ChainIDStrPrime
		solana = common.ChainIDStrSolana
	)

	testCases := []struct {
		name    string
		src     string
		addr    string
		tokenID uint16
		amounts []uint64
		err     string
	}{
		{"from cardano", prime, testBtcPayoutAddr, testBtcWrappedID, []uint64{20}, ""},
		{"from cardano below minimum", prime, testBtcPayoutAddr, testBtcWrappedID, []uint64{19}, "below minimum"},
		{"from cardano at the limit", prime, testBtcPayoutAddr, testBtcWrappedID, []uint64{1000, 500}, ""},
		{"from cardano above the limit", prime, testBtcPayoutAddr, testBtcWrappedID, []uint64{1000, 501}, "greater than maximum"},
		{"currency of the source", prime, testBtcPayoutAddr, 1, []uint64{2_000_000}, "only wrapped bitcoin"},
		{"address of another network", prime, "bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4", testBtcWrappedID, []uint64{20}, "invalid receiver"},
		{"from solana", solana, testBtcPayoutAddr, testBtcWrappedID, []uint64{15_000}, ""},
		{"from solana with a part of a satoshi", solana, testBtcPayoutAddr, testBtcWrappedID, []uint64{15_001}, "whole number of satoshis"},
		{"from solana below minimum", solana, testBtcPayoutAddr, testBtcWrappedID, []uint64{14_990}, "below minimum"},
	}

	for _, tc := range testCases {
		t.Run(tc.name, func(t *testing.T) {
			bt := newBtcControllerTest(t)
			req := commonRequest.CreateBridgingTxRequest{
				SenderAddr: testBtcSolanaAddr, SourceChainID: tc.src, DestinationChainID: common.ChainIDStrBitcoin,
			}

			for _, amount := range tc.amounts {
				req.Transactions = append(req.Transactions, commonRequest.CreateBridgingTxTransactionRequest{
					Addr: tc.addr, Amount: amount, TokenID: tc.tokenID,
				})
			}

			err := bt.tx.validateAndFillOutCreateBridgingTxRequest(1, &req)
			if tc.err == "" {
				require.NoError(t, err)
			} else {
				require.ErrorContains(t, err, tc.err)
			}
		})
	}
}

func TestSubmitBitcoinTx(t *testing.T) {
	bt := newBtcControllerTest(t)
	packet := bt.create(t)
	expectedHash := packet.UnsignedTx.TxHash().String()

	submit := func(psbtText string) (int, string, string) {
		status, result, text := callHandler[struct{ TxHash, Err string }](t, bt.bitcoin.submitTx, "/",
			commonRequest.SubmitBitcoinTxRequest{ChainID: common.ChainIDStrBitcoin, Psbt: psbtText})

		return status, result.TxHash, text
	}

	unsigned, err := packet.B64Encode()
	require.NoError(t, err)

	status, _, text := submit(unsigned)
	require.Equal(t, http.StatusBadRequest, status)
	require.Contains(t, text, "not signed")

	signed := bt.sign(t, packet)

	// the finalized tx reaches the API, and one that is already known is not an error
	for _, answer := range []struct {
		status int
		body   string
	}{
		{http.StatusOK, expectedHash},
		{http.StatusBadRequest, `sendrawtransaction RPC error: {"code":-27,"message":"txn-already-in-mempool"}`},
	} {
		bt.api.broadcastFn = func(rawTx string) (int, string) {
			raw, err := hex.DecodeString(rawTx)
			require.NoError(t, err)

			var tx wire.MsgTx

			require.NoError(t, tx.Deserialize(bytes.NewReader(raw)))
			require.Equal(t, expectedHash, tx.TxHash().String())
			require.Len(t, tx.TxIn[0].Witness, 1)

			return answer.status, answer.body
		}

		status, hash, text := submit(signed)
		require.Equal(t, http.StatusOK, status, text)
		require.Equal(t, expectedHash, hash)
	}

	bt.api.broadcastFn = func(string) (int, string) {
		return http.StatusBadRequest, `{"code":-25,"message":"bad-txns-inputs-missingorspent"}`
	}

	status, _, text = submit(signed)
	require.Equal(t, http.StatusBadRequest, status)
	require.Contains(t, text, "already spent")

	bt.api.broadcastFn = func(string) (int, string) {
		return http.StatusBadRequest, `{"code":-26,"message":"mempool min fee not met"}`
	}

	status, _, text = submit(signed)
	require.Equal(t, http.StatusBadRequest, status)
	require.Contains(t, text, "min fee not met")

	bt.api.broadcastFn = func(string) (int, string) { return http.StatusForbidden, "" }

	status, _, text = submit(signed)
	require.Equal(t, http.StatusInternalServerError, status, text)
}

// a deposit that was sent before must not be reported as refused: the sender would pay again
func TestSubmitBitcoinTx_SentBefore(t *testing.T) {
	const confirmed = `{"confirmed": true, "block_height": 10, "block_hash": "` + testBtcUtxoHash + `", "block_time": 1}`

	bt := newBtcControllerTest(t)
	bt.api.broadcastFn = func(string) (int, string) {
		return http.StatusBadRequest, `{"code":-25,"message":"bad-txns-inputs-missingorspent"}`
	}

	spent := bt.create(t)
	oldAddress := bt.create(t)
	script, err := btcwallet.PkScriptFromAddress(testBtcPayoutAddr, btccommon.NetworkTestnet4)
	require.NoError(t, err)

	oldAddress.UnsignedTx.TxOut[btcsendtx.BridgeOutputIndex].PkScript = script

	for name, packet := range map[string]*psbt.Packet{
		"its outputs are spent": spent, "the bridging address changed": oldAddress,
	} {
		signed := bt.sign(t, packet)

		for _, tc := range []struct {
			txStatus string
			status   int
		}{
			{confirmed, http.StatusOK},
			{`{"confirmed": false}`, http.StatusOK},
			{"not json", http.StatusInternalServerError},
			{"", http.StatusBadRequest},
		} {
			bt.api.txStatus = tc.txStatus

			status, result, text := callHandler[struct{ TxHash string }](t, bt.bitcoin.submitTx, "/",
				commonRequest.SubmitBitcoinTxRequest{ChainID: common.ChainIDStrBitcoin, Psbt: signed})
			require.Equal(t, tc.status, status, "%s: %s", name, text)

			if status == http.StatusOK {
				require.Equal(t, packet.UnsignedTx.TxHash().String(), result.TxHash)
			}
		}
	}
}

func TestSubmitBitcoinTx_RefusesOtherTxs(t *testing.T) {
	bt := newBtcControllerTest(t)
	bt.api.broadcastFn = func(string) (int, string) {
		t.Error("must not be broadcast")

		return http.StatusOK, ""
	}

	// the bridge output pays somebody else, e.g. a bridging address that is not used any more
	packet := bt.create(t)
	script, err := btcwallet.PkScriptFromAddress(testBtcPayoutAddr, btccommon.NetworkTestnet4)
	require.NoError(t, err)

	packet.UnsignedTx.TxOut[btcsendtx.BridgeOutputIndex].PkScript = script

	status, errResponse, _ := callHandler[response.ErrorResponse](t, bt.bitcoin.submitTx, "/",
		commonRequest.SubmitBitcoinTxRequest{ChainID: common.ChainIDStrBitcoin, Psbt: bt.sign(t, packet)})
	require.Equal(t, http.StatusBadRequest, status)
	require.Contains(t, errResponse.Err, "not a bridging tx")

	status, errResponse, _ = callHandler[response.ErrorResponse](t, bt.bitcoin.submitTx, "/",
		commonRequest.SubmitBitcoinTxRequest{
			ChainID: common.ChainIDStrPrime, Psbt: base64.StdEncoding.EncodeToString([]byte("x")),
		})
	require.Equal(t, http.StatusBadRequest, status)
	require.Contains(t, errResponse.Err, "not configured or disabled")
}

func TestBitcoinGetBalance(t *testing.T) {
	bt := newBtcControllerTest(t)

	get := func(chainID, addr string) (int, response.BitcoinAddressBalanceResponse) {
		status, balance, _ := callHandler[response.BitcoinAddressBalanceResponse](
			t, bt.bitcoin.getBalance, fmt.Sprintf("/?chainId=%s&address=%s", chainID, addr), nil)

		return status, balance
	}

	status, balance := get(common.ChainIDStrBitcoin, bt.senderAddr)
	require.Equal(t, http.StatusOK, status)
	require.Equal(t, response.BitcoinAddressBalanceResponse{
		Chain: common.ChainIDStrBitcoin, Address: bt.senderAddr, Amount: "270000", PendingAmount: "5000",
	}, balance)

	for _, query := range [][2]string{
		{"", bt.senderAddr}, {common.ChainIDStrPrime, bt.senderAddr},
		{common.ChainIDStrBitcoin, ""}, {common.ChainIDStrBitcoin, testBtcEvmAddr},
	} {
		status, _ = get(query[0], query[1])
		require.Equal(t, http.StatusBadRequest, status, query)
	}
}

func TestBitcoinGetTxConfirmations(t *testing.T) {
	inBlock10 := fmt.Sprintf(`{"confirmed": true, "block_height": 10, "block_hash": "%s"}`, testBtcUtxoHash)

	get := func(bt *btcControllerTest, chainID, txHash string) (int, uint64) {
		status, result, _ := callHandler[response.BitcoinTxConfirmationsResponse](
			t, bt.bitcoin.getTxConfirmations, fmt.Sprintf("/?chainId=%s&txHash=%s", chainID, txHash), nil)

		return status, result.Confirmations
	}

	for name, tc := range map[string]struct {
		txStatus      string
		tipHeight     int64
		confirmations uint64
	}{
		"unknown tx":                   {tipHeight: 10},
		"in the mempool":               {txStatus: `{"confirmed": false}`, tipHeight: 10},
		"in the last block":            {txStatus: inBlock10, tipHeight: 10, confirmations: 1},
		"five blocks deep":             {txStatus: inBlock10, tipHeight: 15, confirmations: 6},
		"tip of a server that is late": {txStatus: inBlock10, tipHeight: 9, confirmations: 1},
	} {
		t.Run(name, func(t *testing.T) {
			bt := newBtcControllerTest(t)
			bt.api.txStatus, bt.api.tipHeight = tc.txStatus, tc.tipHeight

			status, confirmations := get(bt, common.ChainIDStrBitcoin, testBtcUtxoHash)
			require.Equal(t, http.StatusOK, status)
			require.Equal(t, tc.confirmations, confirmations)
		})
	}

	bt := newBtcControllerTest(t)

	for _, query := range [][2]string{
		{"", testBtcUtxoHash}, {common.ChainIDStrPrime, testBtcUtxoHash},
		{common.ChainIDStrBitcoin, ""}, {common.ChainIDStrBitcoin, "11"},
		{common.ChainIDStrBitcoin, strings.Repeat("x", 64)},
	} {
		status, _ := get(bt, query[0], query[1])
		require.Equal(t, http.StatusBadRequest, status, query)
	}
}

// AD-1284: an unknown source chain got two JSON responses, one after the other. callHandler fails on that.
func TestBridgingTx_UnknownCurrencyIsAnsweredOnce(t *testing.T) {
	bt := newBtcControllerTest(t)
	body := commonRequest.CreateBridgingTxRequest{SourceChainID: "unknown"}

	for name, handler := range map[string]http.HandlerFunc{
		"fee": bt.tx.getBridgingTxFee, "create": bt.tx.createBridgingTx,
	} {
		code, _, text := callHandler[map[string]any](t, handler, "/"+name, body)
		require.Equal(t, http.StatusBadRequest, code, name)
		require.Contains(t, text, "validation error", name)
	}
}
