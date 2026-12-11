package common

const (
	ChainIDStrPrime    = "prime"
	ChainIDStrVector   = "vector"
	ChainIDStrNexus    = "nexus"
	ChainIDStrCardano  = "cardano"
	ChainIDStrPolygon  = "polygon"
	ChainIDStrEthereum = "ethereum"
	ChainIDStrKatana   = "katana"
	ChainIDStrSei      = "sei"
	ChainIDStrArbitrum = "arbitrum"
	ChainIDStrScroll   = "scroll"
	ChainIDStrUnichain = "unichain"
	ChainIDStrTempo    = "tempo"
	ChainIDStrSolana   = "solana"
)

func IsCardanoChainID(chainID string) bool {
	return chainID == ChainIDStrCardano ||
		chainID == ChainIDStrPrime ||
		chainID == ChainIDStrVector
}

func IsEvmChainID(chainID string) bool {
	return chainID == ChainIDStrNexus ||
		chainID == ChainIDStrPolygon ||
		chainID == ChainIDStrEthereum ||
		chainID == ChainIDStrKatana ||
		chainID == ChainIDStrSei ||
		chainID == ChainIDStrArbitrum ||
		chainID == ChainIDStrScroll ||
		chainID == ChainIDStrUnichain ||
		chainID == ChainIDStrTempo
}

func IsSolanaChainID(chainID string) bool {
	return chainID == ChainIDStrSolana
}

// ChainDecimals returns the number of decimals of the currency and tokens of the chain.
// It is the single place that defines per-chain decimals.
func ChainDecimals(chainID string) uint8 {
	switch {
	case IsCardanoChainID(chainID), chainID == ChainIDStrTempo:
		return DfmDecimals
	case IsSolanaChainID(chainID):
		return SolanaDecimals
	default:
		return WeiDecimals
	}
}
