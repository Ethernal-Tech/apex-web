package cardanotx

import (
	"bytes"

	"github.com/Ethernal-Tech/cardano-infrastructure/wallet"
)

func IsValidOutputAddress(addr string, networkID wallet.CardanoNetworkType) bool {
	cardAddr, err := wallet.NewCardanoAddressFromString(addr)
	if err != nil ||
		cardAddr.GetInfo().AddressType == wallet.RewardAddress ||
		cardAddr.GetInfo().Network != networkID {
		return false
	}

	return true
}

// IsValidReceiverAddress has the rule of the oracle for receivers (the same function in apex-bridge). Byron
// addresses are refused by header, since the parser panics on a malformed one, and the address must be in
// canonical form, since the parser accepts encodings that the ledger rejects
func IsValidReceiverAddress(addr string, networkID wallet.CardanoNetworkType) bool {
	cardAddr, err := wallet.NewCardanoAddressFromString(addr)
	if err != nil || wallet.GetAddressTypeFromHeader(cardAddr.GetBytes()[0]) == wallet.ByronAddress {
		return false
	}

	info := cardAddr.GetInfo()
	if info.AddressType == wallet.RewardAddress || info.Network != networkID || len(info.Extra) > 0 {
		return false
	}

	rebuilt, err := info.ToCardanoAddress()

	return err == nil && bytes.Equal(rebuilt.GetBytes(), cardAddr.GetBytes()) && rebuilt.String() == addr
}
