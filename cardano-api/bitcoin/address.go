package bitcointx

import (
	"encoding/hex"
	"errors"
	"fmt"
	"strings"

	btccommon "github.com/Ethernal-Tech/bitcoin-infrastructure/common"
	btcsendtx "github.com/Ethernal-Tech/bitcoin-infrastructure/sendtx"
	"github.com/Ethernal-Tech/bitcoin-infrastructure/txbuilder"
	btcwallet "github.com/Ethernal-Tech/bitcoin-infrastructure/wallet"
	"github.com/Ethernal-Tech/cardano-api/common"
	cardanowallet "github.com/Ethernal-Tech/cardano-infrastructure/wallet"
	"github.com/btcsuite/btcd/address/v2"
	"github.com/btcsuite/btcd/btcec/v2"
	"github.com/btcsuite/btcd/btcec/v2/schnorr"
	"github.com/btcsuite/btcd/txscript/v2"
	goEthCommon "github.com/ethereum/go-ethereum/common"
	"github.com/gagliardetto/solana-go"
)

// ValidatePayout checks that sats can be paid to addr: an address of the network with a standard script,
// and an amount that is not dust. The oracle refunds a request with any other receiver
func ValidatePayout(addr string, sats int64, network btccommon.Network) error {
	if err := validateCanonicalAddress(addr, network); err != nil {
		return err
	}

	script, err := btcwallet.PkScriptFromAddress(addr, network)
	if err != nil {
		return err
	}

	return txbuilder.ValidateOutput(script, sats)
}

// validateCanonicalAddress has the rule of the oracle (IsValidBitcoinAddress in apex-bridge): the decoder reads
// any 20 byte witness program as P2WPKH, whatever its version, so the address must encode back to the input.
// Only bech32 may be in upper case
func validateCanonicalAddress(addr string, network btccommon.Network) error {
	params, err := network.Params()
	if err != nil {
		return err
	}

	decoded, err := address.DecodeAddress(addr, params)
	if err != nil {
		return fmt.Errorf("invalid address %s: %w", addr, err)
	}

	encoded := decoded.EncodeAddress()
	isBech32 := strings.HasPrefix(strings.ToLower(addr), params.Bech32HRPSegwit+"1")

	if encoded != addr && !(isBech32 && strings.EqualFold(encoded, addr)) {
		return fmt.Errorf("invalid address %s: not in canonical form", addr)
	}

	switch decoded.(type) {
	case *address.AddressPubKeyHash, *address.AddressScriptHash,
		*address.AddressWitnessPubKeyHash, *address.AddressWitnessScriptHash, *address.AddressTaproot:
		return nil
	default:
		return fmt.Errorf("invalid address %s: unsupported type", addr)
	}
}

// ReceiverToNote encodes a receiver address for the deposit note, by the type of the destination chain
func ReceiverToNote(dstChainID, addr string) (receiver btcsendtx.Receiver, err error) {
	switch {
	case common.IsCardanoChainID(dstChainID):
		cardanoAddr, err := cardanowallet.NewCardanoAddressFromString(addr)
		if err != nil {
			return receiver, fmt.Errorf("invalid cardano address %s: %w", addr, err)
		}

		receiver = btcsendtx.Receiver{Encoding: btcsendtx.EncodingCardano, Bytes: cardanoAddr.GetBytes()}
	case common.IsEvmChainID(dstChainID):
		if !goEthCommon.IsHexAddress(addr) {
			return receiver, fmt.Errorf("invalid evm address %s", addr)
		}

		receiver = btcsendtx.Receiver{
			Encoding: btcsendtx.EncodingEVM, Bytes: goEthCommon.HexToAddress(addr).Bytes(),
		}
	case common.IsSolanaChainID(dstChainID):
		pubKey, err := solana.PublicKeyFromBase58(addr)
		if err != nil {
			return receiver, fmt.Errorf("invalid solana address %s: %w", addr, err)
		}

		receiver = btcsendtx.Receiver{Encoding: btcsendtx.EncodingSolana, Bytes: pubKey.Bytes()}
	default:
		return receiver, fmt.Errorf("bitcoin can not be bridged to chain: %s", dstChainID)
	}

	return receiver, receiver.Validate()
}

// ReceiverFromNote is the reverse of ReceiverToNote
func ReceiverFromNote(dstChainID string, receiver btcsendtx.Receiver) (string, error) {
	if err := receiver.Validate(); err != nil {
		return "", err
	}

	switch {
	case common.IsCardanoChainID(dstChainID) && receiver.Encoding == btcsendtx.EncodingCardano:
		cardanoAddr, err := cardanowallet.NewCardanoAddress(receiver.Bytes)
		if err != nil {
			return "", fmt.Errorf("invalid cardano address: %w", err)
		}

		return cardanoAddr.String(), nil
	case common.IsEvmChainID(dstChainID) && receiver.Encoding == btcsendtx.EncodingEVM:
		return goEthCommon.BytesToAddress(receiver.Bytes).Hex(), nil
	case common.IsSolanaChainID(dstChainID) && receiver.Encoding == btcsendtx.EncodingSolana:
		return solana.PublicKeyFromBytes(receiver.Bytes).String(), nil
	default:
		return "", fmt.Errorf("receiver encoding %d does not fit chain: %s", receiver.Encoding, dstChainID)
	}
}

// AddressFromScript returns the address of an output script, or an empty string if it has none
func AddressFromScript(script []byte, network btccommon.Network) string {
	params, err := network.Params()
	if err != nil {
		return ""
	}

	_, addrs, _, err := txscript.ExtractPkScriptAddrs(script, params)
	if err != nil || len(addrs) != 1 {
		return ""
	}

	return addrs[0].EncodeAddress()
}

// SenderKeys are the parts of the sender's inputs that can not be read from the address
type SenderKeys struct {
	// TaprootKey is the x-only internal key of a taproot sender
	TaprootKey []byte
	// RedeemScript is the P2WPKH script behind a P2SH sender
	RedeemScript []byte
}

// NewSenderKeys derives them from the public key the user's wallet returns for addr: 33 bytes, or 32
// bytes (x-only) for taproot, in hex. A P2SH sender must have it, for a taproot sender it is optional
// (some wallets do not find their key without it), for the others it is not used
func NewSenderKeys(addr, publicKeyHex string, network btccommon.Network) (keys SenderKeys, err error) {
	script, err := btcwallet.PkScriptFromAddress(addr, network)
	if err != nil {
		return keys, fmt.Errorf("invalid sender address: %w", err)
	}

	isP2SH := txscript.IsPayToScriptHash(script)

	if !isP2SH && !txscript.IsPayToTaproot(script) {
		return keys, nil
	}

	if publicKeyHex == "" {
		if isP2SH {
			return keys, errors.New("public key is required for a P2SH sender address")
		}

		return keys, nil
	}

	raw, err := hex.DecodeString(publicKeyHex)
	if err != nil {
		return keys, fmt.Errorf("invalid sender public key: %w", err)
	}

	if isP2SH {
		if _, err := btcec.ParsePubKey(raw); err != nil || len(raw) != btcec.PubKeyBytesLenCompressed {
			return keys, errors.New("invalid sender public key: 33 bytes expected")
		}

		// OP_0 <20 bytes key hash>
		keys.RedeemScript = append([]byte{txscript.OP_0, txscript.OP_DATA_20}, address.Hash160(raw)...)

		return keys, nil
	}

	if len(raw) == btcec.PubKeyBytesLenCompressed {
		raw = raw[1:]
	}

	if _, err := schnorr.ParsePubKey(raw); err != nil {
		return keys, fmt.Errorf("invalid sender public key: %w", err)
	}

	keys.TaprootKey = raw

	return keys, nil
}
