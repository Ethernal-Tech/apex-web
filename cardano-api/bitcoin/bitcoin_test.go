package bitcointx

import (
	"bytes"
	"encoding/base64"
	"encoding/hex"
	"strings"
	"testing"

	btccommon "github.com/Ethernal-Tech/bitcoin-infrastructure/common"
	btcsendtx "github.com/Ethernal-Tech/bitcoin-infrastructure/sendtx"
	btcwallet "github.com/Ethernal-Tech/bitcoin-infrastructure/wallet"
	"github.com/Ethernal-Tech/cardano-api/common"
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
	testCardanoAddr = "addr_test1wrz24vv4tvfqsywkxn36rv5zagys2d7euafcgt50gmpgqpq4ju9uv"
	testEvmAddr     = "0x8F371EeFe210ad18a2Ce45d51B48E56aBa1a58A9"
	testSolanaAddr  = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM"
)

func TestConfigInit(t *testing.T) {
	config := &BitcoinChainConfig{Network: "TestNet4", APIURL: "https://mempool.space/testnet4/api"}
	require.NoError(t, config.Init(hclog.NewNullLogger()))
	require.Equal(t, btccommon.NetworkTestnet4, config.Network)
	require.NotNil(t, config.TxProvider)

	require.Error(t, (&BitcoinChainConfig{Network: "testnet3", APIURL: "https://a.b"}).Init(hclog.NewNullLogger()))
	require.Error(t, (&BitcoinChainConfig{Network: "testnet4"}).Init(hclog.NewNullLogger()))
}

func TestReceiverNoteRoundTrip(t *testing.T) {
	for chainID, addr := range map[string]string{
		common.ChainIDStrPrime:  testCardanoAddr,
		common.ChainIDStrNexus:  testEvmAddr,
		common.ChainIDStrSolana: testSolanaAddr,
	} {
		receiver, err := ReceiverToNote(chainID, addr)
		require.NoError(t, err, chainID)

		decoded, err := ReceiverFromNote(chainID, receiver)
		require.NoError(t, err, chainID)
		require.Equal(t, addr, decoded)

		_, err = ReceiverToNote(chainID, "invalid")
		require.Error(t, err, chainID)
	}

	_, err := ReceiverToNote(common.ChainIDStrBitcoin, testEvmAddr)
	require.ErrorContains(t, err, "can not be bridged")

	evmReceiver, err := ReceiverToNote(common.ChainIDStrNexus, testEvmAddr)
	require.NoError(t, err)

	_, err = ReceiverFromNote(common.ChainIDStrPrime, evmReceiver)
	require.ErrorContains(t, err, "does not fit chain")

	_, err = ReceiverFromNote(common.ChainIDStrPrime, btcsendtx.Receiver{Encoding: btcsendtx.EncodingCardano})
	require.Error(t, err)
}

func TestNewSenderKeys(t *testing.T) {
	const network = btccommon.NetworkTestnet4

	params, err := network.Params()
	require.NoError(t, err)

	key, err := btcec.NewPrivateKey()
	require.NoError(t, err)

	pubKey := key.PubKey().SerializeCompressed()
	xOnly := schnorr.SerializePubKey(key.PubKey())

	redeem := append([]byte{txscript.OP_0, txscript.OP_DATA_20}, address.Hash160(pubKey)...)

	taproot, err := address.NewAddressTaproot(
		schnorr.SerializePubKey(txscript.ComputeTaprootKeyNoScript(key.PubKey())), params)
	require.NoError(t, err)

	nested, err := address.NewAddressScriptHash(redeem, params)
	require.NoError(t, err)

	segwit, err := address.NewAddressWitnessPubKeyHash(address.Hash160(pubKey), params)
	require.NoError(t, err)

	// wallets return the taproot key with or without the parity byte
	for _, raw := range [][]byte{pubKey, xOnly} {
		keys, err := NewSenderKeys(taproot.EncodeAddress(), hex.EncodeToString(raw), network)
		require.NoError(t, err)
		require.Equal(t, SenderKeys{TaprootKey: xOnly}, keys)
	}

	keys, err := NewSenderKeys(nested.EncodeAddress(), hex.EncodeToString(pubKey), network)
	require.NoError(t, err)
	require.Equal(t, SenderKeys{RedeemScript: redeem}, keys)

	_, err = NewSenderKeys(nested.EncodeAddress(), "", network)
	require.ErrorContains(t, err, "public key is required")

	_, err = NewSenderKeys(nested.EncodeAddress(), hex.EncodeToString(xOnly), network)
	require.ErrorContains(t, err, "33 bytes expected")

	_, err = NewSenderKeys(taproot.EncodeAddress(), "zz", network)
	require.Error(t, err)

	for _, publicKey := range []string{"", hex.EncodeToString(pubKey)} {
		keys, err = NewSenderKeys(segwit.EncodeAddress(), publicKey, network)
		require.NoError(t, err)
		require.Equal(t, SenderKeys{}, keys)
	}

	_, err = NewSenderKeys(segwit.EncodeAddress(), "", btccommon.NetworkMainnet)
	require.ErrorContains(t, err, "invalid sender address")
}

func TestValidatePayout(t *testing.T) {
	const addr = "tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx"

	require.NoError(t, ValidatePayout(addr, 294, btccommon.NetworkTestnet4))
	require.Error(t, ValidatePayout(addr, 293, btccommon.NetworkTestnet4))
	require.Error(t, ValidatePayout(addr, 1000, btccommon.NetworkMainnet))

	require.NoError(t, ValidatePayout(strings.ToUpper(addr), 1000, btccommon.NetworkTestnet4))

	// the same key hash as witness version 1: the decoder takes it for addr
	const otherVersion = "tb1pw508d6qejxtdg4y5r3zarvary0c5xw7kcr49c0"

	_, err := btcwallet.PkScriptFromAddress(otherVersion, btccommon.NetworkTestnet4)
	require.NoError(t, err)
	require.ErrorContains(t, ValidatePayout(otherVersion, 1000, btccommon.NetworkTestnet4), "not in canonical form")
}

func TestExtractSignedTx(t *testing.T) {
	key, err := btcec.NewPrivateKey()
	require.NoError(t, err)

	outputKey := txscript.ComputeTaprootKeyNoScript(key.PubKey())
	script, err := txscript.PayToTaprootScript(outputKey)
	require.NoError(t, err)

	prevOut := wire.NewTxOut(10_000, script)
	unsigned := wire.NewMsgTx(2)
	unsigned.AddTxIn(wire.NewTxIn(&wire.OutPoint{Index: 1}, nil, nil))
	unsigned.AddTxOut(wire.NewTxOut(9_000, script))

	packet, err := psbt.NewFromUnsignedTx(unsigned)
	require.NoError(t, err)

	packet.Inputs[0].WitnessUtxo = prevOut

	encode := func() (raw []byte) {
		var buf bytes.Buffer

		require.NoError(t, packet.Serialize(&buf))

		return buf.Bytes()
	}

	_, err = ExtractSignedTx(base64.StdEncoding.EncodeToString(encode()))
	require.ErrorContains(t, err, "not signed")

	sigHashes := txscript.NewTxSigHashes(unsigned, txscript.NewCannedPrevOutputFetcher(script, prevOut.Value))
	sig, err := txscript.RawTxInTaprootSignature(
		unsigned, sigHashes, 0, prevOut.Value, script, nil, txscript.SigHashDefault, key)
	require.NoError(t, err)

	packet.Inputs[0].TaprootKeySpendSig = sig

	signed := encode()

	require.NoError(t, psbt.MaybeFinalizeAll(packet))

	// with and without finalized inputs, in both encodings
	for _, raw := range [][]byte{signed, encode()} {
		for _, encoded := range []string{hex.EncodeToString(raw), base64.StdEncoding.EncodeToString(raw)} {
			tx, err := ExtractSignedTx(encoded)
			require.NoError(t, err)
			require.Equal(t, unsigned.TxHash(), tx.TxHash())
			require.Equal(t, wire.TxWitness{sig}, tx.TxIn[0].Witness)
		}
	}

	for _, invalid := range []string{"", "abcd", "not a psbt!"} {
		_, err = ExtractSignedTx(invalid)
		require.Error(t, err)
	}
}
