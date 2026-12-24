package core

import (
	"context"
	"fmt"
	"math/big"
	"sync"
	"time"

	"github.com/Ethernal-Tech/bitcoin-infrastructure/runes"
	bitcointx "github.com/Ethernal-Tech/cardano-api/bitcoin"
	cardanotx "github.com/Ethernal-Tech/cardano-api/cardano"
	"github.com/Ethernal-Tech/cardano-api/common"
	solanatx "github.com/Ethernal-Tech/cardano-api/solana"
	"github.com/Ethernal-Tech/cardano-api/telemetry"
	"github.com/Ethernal-Tech/cardano-infrastructure/logger"
	"github.com/Ethernal-Tech/cardano-infrastructure/sendtx"
	cardanowallet "github.com/Ethernal-Tech/cardano-infrastructure/wallet"
	solanawallet "github.com/Ethernal-Tech/solana-infrastructure/wallet"
	goEthCommon "github.com/ethereum/go-ethereum/common"
	"github.com/hashicorp/go-hclog"
)

type APIConfig struct {
	Port           uint32   `json:"port"`
	PathPrefix     string   `json:"pathPrefix"`
	AllowedHeaders []string `json:"allowedHeaders"`
	AllowedOrigins []string `json:"allowedOrigins"`
	AllowedMethods []string `json:"allowedMethods"`
	APIKeyHeader   string   `json:"apiKeyHeader"`
	APIKeys        []string `json:"apiKeys"`
	UTXOCacheKeys  []string `json:"utxoCacheKeys"`
}

type BridgingAddresses struct {
	BridgingAddress string `json:"address"`
	FeeAddress      string `json:"feeAddress"`
}

type EthChainConfig struct {
	ChainID   string `json:"-"`
	IsEnabled bool   `json:"isEnabled"`
}

type SolanaChainConfig struct {
	ChainID         string                      `json:"-"`
	TreasuryAddress string                      `json:"treasuryAddress"`
	ChainSpecific   *solanatx.SolanaChainConfig `json:"chainSpecific"`
	IsEnabled       bool                        `json:"isEnabled"`
}

type BitcoinChainConfig struct {
	ChainID       string                        `json:"-"`
	ChainSpecific *bitcointx.BitcoinChainConfig `json:"chainSpecific"`
	IsEnabled     bool                          `json:"isEnabled"`
}

type CardanoChainConfig struct {
	ChainID           string                           `json:"-"`
	NetworkMagic      uint32                           `json:"networkMagic"`
	NetworkID         cardanowallet.CardanoNetworkType `json:"networkID"`
	BridgingAddresses BridgingAddresses                `json:"bridgingAddresses"`
	TreasuryAddress   string                           `json:"treasuryAddress"`
	ChainSpecific     *cardanotx.CardanoChainConfig    `json:"chainSpecific"`
	IsEnabled         bool                             `json:"isEnabled"`
}

type OracleAPISettings struct {
	URL    string `json:"url"`
	APIKey string `json:"apiKey"`
}

type AppSettings struct {
	// Whether to use the oracle to retrieve bridging addresses or use txprovider
	UseOracleForBridgingAddressRetrieval bool `json:"useOracleForBridgingAddressRetrieval"`
	// Logger configuration
	Logger logger.LoggerConfig `json:"logger"`
}

type EcosystemToken struct {
	ID   uint16 `json:"id"`
	Name string `json:"name"`
}

type DirectionConfigFile struct {
	Directions      map[string]DirectionConfig `json:"directions"`
	EcosystemTokens []EcosystemToken           `json:"ecosystemTokens"`
}

type DirectionConfig struct {
	DestinationChain map[string]TokenPairs `json:"destChain"`
	Tokens           map[uint16]Token      `json:"tokens"`
}

type TokenPairs = []TokenPair

type TokenPair struct {
	SourceTokenID      uint16 `json:"srcTokenID"`
	DestinationTokenID uint16 `json:"dstTokenID"`
}

type Token struct {
	ChainSpecific     string `json:"chainSpecific"`
	LockUnlock        bool   `json:"lockUnlock"`
	IsWrappedCurrency bool   `json:"isWrappedCurrency"`
}

type ReactorBridgingSettings struct {
	// For each chain, the minimum fee required to cover the submission of the currency transaction
	// on the destination chain
	MinChainFeeForBridging map[string]*big.Int `json:"minChainFeeForBridging"`
	// For each chain, the minimum allowed UTXO value
	MinUtxoChainValue map[string]uint64 `json:"minUtxoChainValue"`
	// Minimum value allowed to be bridged
	MinValueToBridge uint64 `json:"minValueToBridge"`
	// Maximum amount of currency allowed to be bridged
	MaxAmountAllowedToBridge string `json:"maxAmountAllowedToBridge" swaggertype:"string"`
	// Maximum number of receivers allowed in a bridging request
	MaxReceiversPerBridgingRequest int `json:"maxReceiversPerBridgingRequest"`
	// Reactor Allowed directions map [src chain] => list of dst chains
	AllowedDirections map[string][]string `json:"allowedDirections"`
} // @name BridgingSettings

type SkylineBridgingSettings struct {
	// For each chain, the minimum fee required to cover the submission of the currency transaction
	// on the destination chain
	MinChainFeeForBridging map[string]*big.Int `json:"minChainFeeForBridging"`
	// For each chain, the minimum fee required to cover the submission of the native token transaction
	// on the destination chain
	MinChainFeeForBridgingTokens map[string]uint64 `json:"minChainFeeForBridgingTokens"`
	// For each chain, the minimum fee required to cover operational costs
	MinOperationFee map[string]*big.Int `json:"minOperationFee"`
	// For each chain, the minimum allowed UTXO value
	MinUtxoChainValue map[string]uint64 `json:"minUtxoChainValue"`
	// Minimum value allowed to be bridged
	MinValueToBridge uint64 `json:"minValueToBridge"`
	// Maximum amount of currency allowed to be bridged
	MaxAmountAllowedToBridge string `json:"maxAmountAllowedToBridge" swaggertype:"string"`
	// Maximum amount of native tokens allowed to be bridged
	MaxTokenAmountAllowedToBridge string `json:"maxTokenAmountAllowedToBridge" swaggertype:"string"`
	// Minimum amount of colored tokens allowed to be bridged
	MinColCoinsAllowedToBridge map[string]*big.Int `json:"minColCoinsAllowedToBridge"`
	// Maximum number of receivers allowed in a bridging request
	MaxReceiversPerBridgingRequest int `json:"maxReceiversPerBridgingRequest"`
	// For each Bitcoin chain, the number of blocks after which a deposit is confirmed
	BitcoinConfirmationBlockCount map[string]uint64 `json:"bitcoinConfirmationBlockCount,omitempty"`
	// For each Bitcoin chain, the maximum amount of satoshis in one transfer, fees included
	BitcoinMaxAmountAllowedToBridgeSats map[string]uint64 `json:"bitcoinMaxAmountAllowedToBridgeSats,omitempty"`
	// For each chain, the direction config
	DirectionConfig map[string]DirectionConfig `json:"directionConfig"`
	// All defined tokens across the whole ecosystem
	EcosystemTokens []EcosystemToken `json:"ecosystemTokens"`
} // @name BridgingSettings

type AppConfig struct {
	RunMode common.VCRunMode `json:"runMode"`

	cardanoChainsMu sync.RWMutex
	evmChainsMu     sync.RWMutex
	solanaChainsMu  sync.RWMutex
	bitcoinChainsMu sync.RWMutex
	CardanoChains   map[string]*CardanoChainConfig `json:"cardanoChains"`
	EthChains       map[string]*EthChainConfig     `json:"ethChains"`
	SolanaChains    map[string]*SolanaChainConfig  `json:"solanaChains"`
	BitcoinChains   map[string]*BitcoinChainConfig `json:"bitcoinChains,omitempty"`
	// Path to the chain IDs config file, the same one apex-bridge uses. Required for Bitcoin chains
	ChainIDsConfigPath      string                    `json:"chainIDsConfigPath,omitempty"`
	ChainIDs                common.ChainIDConverter   `json:"-"`
	UtxoCacheTimeout        time.Duration             `json:"utxoCacheTimeout"`
	OracleAPI               OracleAPISettings         `json:"oracleApi"`
	Settings                AppSettings               `json:"appSettings"`
	ReactorBridgingSettings ReactorBridgingSettings   `json:"-"`
	SkylineBridgingSettings SkylineBridgingSettings   `json:"-"`
	APIConfig               APIConfig                 `json:"api"`
	Indexer                 *IndexerConfig            `json:"indexer,omitempty"`
	Telemetry               telemetry.TelemetryConfig `json:"telemetry"`
}

func (appConfig *AppConfig) FillOut(ctx context.Context, logger hclog.Logger) error {
	appConfig.cardanoChainsMu.Lock()

	for chainID, cardanoChainConfig := range appConfig.CardanoChains {
		cardanoChainConfig.ChainID = chainID
		cardanoChainConfig.ChainSpecific.NetworkID = cardanoChainConfig.NetworkID
		cardanoChainConfig.ChainSpecific.NetworkMagic = cardanoChainConfig.NetworkMagic
	}

	appConfig.cardanoChainsMu.Unlock()

	appConfig.evmChainsMu.Lock()

	for chainID, ethChainConfig := range appConfig.EthChains {
		ethChainConfig.ChainID = chainID
	}

	appConfig.evmChainsMu.Unlock()

	if err := appConfig.fillOutSolanaChains(); err != nil {
		return err
	}

	if err := appConfig.fillOutBitcoinChains(logger); err != nil {
		return err
	}

	if err := appConfig.fillOutIndexer(); err != nil {
		return err
	}

	settingsRequestURL := fmt.Sprintf("%s/api/Settings/Get", appConfig.OracleAPI.URL)

	logger.Debug("fetching settings from oracle API", "url", settingsRequestURL)

	switch appConfig.RunMode {
	case common.ReactorMode:
		return appConfig.fillOutReactorSpecific(ctx, settingsRequestURL, logger)
	case common.SkylineMode:
		return appConfig.fillOutSkylineSpecific(ctx, settingsRequestURL, logger)
	default:
		return fmt.Errorf("unsupported run mode: %v", appConfig.RunMode)
	}
}

func (appConfig *AppConfig) fillOutSolanaChains() error {
	appConfig.solanaChainsMu.Lock()
	defer appConfig.solanaChainsMu.Unlock()

	for chainID, solanaChainConfig := range appConfig.SolanaChains {
		solanaChainConfig.ChainID = chainID

		if solanaChainConfig.ChainSpecific != nil {
			txProvider, err := solanawallet.NewProvider(solanaChainConfig.ChainSpecific.JSONRPCAddress, nil)
			if err != nil {
				return fmt.Errorf("failed to create tx provider: %w", err)
			}

			solanaChainConfig.ChainSpecific.TxProvider = txProvider
		}
	}

	return nil
}

func (appConfig *AppConfig) fillOutBitcoinChains(logger hclog.Logger) error {
	appConfig.bitcoinChainsMu.Lock()
	defer appConfig.bitcoinChainsMu.Unlock()

	if len(appConfig.BitcoinChains) == 0 {
		return nil
	}

	if appConfig.RunMode != common.SkylineMode {
		return fmt.Errorf("bitcoin chains are supported only in %s mode", common.SkylineMode)
	}

	if appConfig.ChainIDsConfigPath == "" {
		return fmt.Errorf("chainIDsConfigPath is required for bitcoin chains")
	}

	chainIDs, err := common.LoadChainIDConverter(appConfig.ChainIDsConfigPath)
	if err != nil {
		return err
	}

	appConfig.ChainIDs = chainIDs

	for chainID, chainConfig := range appConfig.BitcoinChains {
		chainConfig.ChainID = chainID

		if chainConfig.ChainSpecific == nil {
			return fmt.Errorf("missing chain specific config for chain: %s", chainID)
		}

		if err := chainConfig.ChainSpecific.Init(logger.Named(chainID + "_api")); err != nil {
			return fmt.Errorf("invalid config for chain %s: %w", chainID, err)
		}
	}

	return nil
}

func (appConfig *AppConfig) fillOutReactorSpecific(
	ctx context.Context, settingsRequestURL string, logger hclog.Logger,
) error {
	return common.RetryForever(ctx, 5*time.Second, func(ctx context.Context) error {
		settingsResponse, err := common.HTTPGet[*ReactorSettingsResponse](
			ctx, settingsRequestURL, appConfig.OracleAPI.APIKey)
		if err != nil {
			logger.Error("failed to fetch settings from oracle API", "err", err)

			return err
		}

		minChainFeeForBridging := make(map[string]*big.Int, len(settingsResponse.MinChainFeeForBridging))

		for chainID, minFeeDfm := range settingsResponse.MinChainFeeForBridging {
			if chainID == common.ChainIDStrNexus {
				minChainFeeForBridging[chainID] = common.DfmToWei(new(big.Int).SetUint64(minFeeDfm))
			} else {
				minChainFeeForBridging[chainID] = new(big.Int).SetUint64(minFeeDfm)
			}
		}

		maxAmountAllowedToBridge, ok := new(big.Int).SetString(settingsResponse.MaxAmountAllowedToBridge, 10)
		if !ok {
			logger.Error("failed to convert MaxAmountAllowedToBridge to big.Int",
				"MaxAmountAllowedToBridge", settingsResponse.MaxAmountAllowedToBridge)

			maxAmountAllowedToBridge = big.NewInt(0)
		}

		appConfig.ReactorBridgingSettings = ReactorBridgingSettings{
			MinChainFeeForBridging:         minChainFeeForBridging,
			MinUtxoChainValue:              settingsResponse.MinUtxoChainValue,
			MinValueToBridge:               settingsResponse.MinValueToBridge,
			MaxAmountAllowedToBridge:       common.DfmToWei(maxAmountAllowedToBridge).String(),
			MaxReceiversPerBridgingRequest: settingsResponse.MaxReceiversPerBridgingRequest,
			AllowedDirections:              settingsResponse.AllowedDirections,
		}

		logger.Debug("applied settings from oracle API", "settings", settingsResponse)

		return nil
	})
}

func (appConfig *AppConfig) fillOutSkylineSpecific(
	ctx context.Context, settingsRequestURL string, logger hclog.Logger,
) error {
	err := common.RetryForever(ctx, 5*time.Second, func(ctx context.Context) error {
		settingsResponse, err := common.HTTPGet[*SkylineSettingsResponse](
			ctx, settingsRequestURL, appConfig.OracleAPI.APIKey)
		if err != nil {
			logger.Error("failed to fetch settings from oracle API", "err", err)

			return err
		}

		minChainFeeForBridging := parseBigIntMap(
			logger,
			settingsResponse.MinChainFeeForBridging,
			"failed to convert MinChainFeeForBridging to big.Int",
		)

		// Bitcoin's minimum bridging fee comes in wei, all its other amounts in satoshis
		for chainID, minFee := range minChainFeeForBridging {
			if common.IsBitcoinChainID(chainID) {
				minChainFeeForBridging[chainID] = common.WeiToSatsCeil(minFee)
			}
		}

		minOperationFee := parseBigIntMap(
			logger,
			settingsResponse.MinOperationFee,
			"failed to convert MinOperationFee to big.Int",
		)

		maxAmountAllowedToBridge := parseBigInt(
			logger,
			settingsResponse.MaxAmountAllowedToBridge,
			"failed to convert MaxAmountAllowedToBridge to big.Int",
		)

		maxTokenAmountAllowedToBridge := parseBigInt(
			logger,
			settingsResponse.MaxTokenAmountAllowedToBridge,
			"failed to convert MaxTokenAmountAllowedToBridge to big.Int",
		)

		minColCoinsAllowedToBridge := parseBigIntMap(
			logger,
			settingsResponse.MinColCoinsAllowedToBridge,
			"failed to convert MinColCoinsAllowedToBridge to big.Int",
		)

		appConfig.SkylineBridgingSettings = SkylineBridgingSettings{
			MinChainFeeForBridging:         minChainFeeForBridging,
			MinChainFeeForBridgingTokens:   settingsResponse.MinChainFeeForBridgingTokens,
			MinOperationFee:                minOperationFee,
			MinUtxoChainValue:              settingsResponse.MinUtxoChainValue,
			MinValueToBridge:               settingsResponse.MinValueToBridge,
			MaxAmountAllowedToBridge:       maxAmountAllowedToBridge.String(),
			MaxTokenAmountAllowedToBridge:  maxTokenAmountAllowedToBridge.String(),
			MinColCoinsAllowedToBridge:     minColCoinsAllowedToBridge,
			MaxReceiversPerBridgingRequest: settingsResponse.MaxReceiversPerBridgingRequest,
			BitcoinConfirmationBlockCount:  settingsResponse.BitcoinConfirmationBlockCount,
			DirectionConfig:                settingsResponse.DirectionConfig,
			EcosystemTokens:                settingsResponse.EcosystemTokens,

			BitcoinMaxAmountAllowedToBridgeSats: settingsResponse.BitcoinMaxAmountAllowedToBridgeSats,
		}

		logger.Debug("applied settings from oracle API", "settings", settingsResponse)

		return nil
	})

	if err != nil {
		return err
	}

	return appConfig.validateDirectionConfig()
}

func (appConfig *AppConfig) GetChainConfig(chainID string) (*CardanoChainConfig, *EthChainConfig, *SolanaChainConfig) {
	if cardanoChainConfig := appConfig.getCardanoChainConfig(chainID); cardanoChainConfig != nil {
		return cardanoChainConfig, nil, nil
	}

	if ethChainConfig := appConfig.getEthChainConfig(chainID); ethChainConfig != nil {
		return nil, ethChainConfig, nil
	}

	return nil, nil, appConfig.getSolanaChainConfig(chainID)
}

func (appConfig *AppConfig) getCardanoChainConfig(chainID string) *CardanoChainConfig {
	appConfig.cardanoChainsMu.RLock()
	defer appConfig.cardanoChainsMu.RUnlock()

	if chainConfig, exists := appConfig.CardanoChains[chainID]; exists && chainConfig.IsEnabled {
		return chainConfig
	}

	return nil
}

func (appConfig *AppConfig) getEthChainConfig(chainID string) *EthChainConfig {
	appConfig.evmChainsMu.RLock()
	defer appConfig.evmChainsMu.RUnlock()

	if chainConfig, exists := appConfig.EthChains[chainID]; exists && chainConfig.IsEnabled {
		return chainConfig
	}

	return nil
}

func (appConfig *AppConfig) getSolanaChainConfig(chainID string) *SolanaChainConfig {
	appConfig.solanaChainsMu.RLock()
	defer appConfig.solanaChainsMu.RUnlock()

	if chainConfig, exists := appConfig.SolanaChains[chainID]; exists && chainConfig.IsEnabled {
		return chainConfig
	}

	return nil
}

// GetBitcoinChainConfig returns the config of an enabled Bitcoin chain, or nil. It is not part of
// GetChainConfig, whose result already has one value per chain type
func (appConfig *AppConfig) GetBitcoinChainConfig(chainID string) *BitcoinChainConfig {
	appConfig.bitcoinChainsMu.RLock()
	defer appConfig.bitcoinChainsMu.RUnlock()

	if chainConfig, exists := appConfig.BitcoinChains[chainID]; exists && chainConfig.IsEnabled {
		return chainConfig
	}

	return nil
}

type sendTxChainConfigSource interface {
	ToSendTxChainConfig(appConfig *AppConfig) (sendtx.ChainConfig, error)
}

// addSendTxChainConfigs adds the send tx config of every chain in chains to result, under mu's read lock
func addSendTxChainConfigs[T sendTxChainConfigSource](
	appConfig *AppConfig, mu *sync.RWMutex, chains map[string]T, result map[string]sendtx.ChainConfig,
) error {
	mu.RLock()
	defer mu.RUnlock()

	for chainID, config := range chains {
		cfg, err := config.ToSendTxChainConfig(appConfig)
		if err != nil {
			return err
		}

		result[chainID] = cfg
	}

	return nil
}

func (appConfig *AppConfig) ToSendTxChainConfigs() (map[string]sendtx.ChainConfig, error) {
	result := make(map[string]sendtx.ChainConfig)

	if err := addSendTxChainConfigs(appConfig, &appConfig.cardanoChainsMu, appConfig.CardanoChains, result); err != nil {
		return nil, err
	}

	if err := addSendTxChainConfigs(appConfig, &appConfig.evmChainsMu, appConfig.EthChains, result); err != nil {
		return nil, err
	}

	if err := addSendTxChainConfigs(appConfig, &appConfig.solanaChainsMu, appConfig.SolanaChains, result); err != nil {
		return nil, err
	}

	if err := addSendTxChainConfigs(
		appConfig, &appConfig.bitcoinChainsMu, appConfig.BitcoinChains, result); err != nil {
		return nil, err
	}

	return result, nil
}

func (appConfig *AppConfig) FetchAndUpdateMultiSigAddresses(ctx context.Context, logger hclog.Logger) error {
	multiSigAddrRequestURL := fmt.Sprintf("%s/api/Settings/GetMultiSigBridgingAddr", appConfig.OracleAPI.URL)

	logger.Debug("fetching multisig addresses from oracle API", "url", multiSigAddrRequestURL)

	return common.RetryForever(ctx, 5*time.Second, func(ctx context.Context) error {
		multiSigAddrResponse, err := common.HTTPGet[*MultiSigAddressesResponse](
			ctx, multiSigAddrRequestURL, appConfig.OracleAPI.APIKey)
		if err != nil {
			return err
		}

		appConfig.updateMultisigAddresses(logger, multiSigAddrResponse.CardanoChains)

		logger.Debug("applied multisig addresses from oracle API", "multiSigAddr", multiSigAddrResponse)

		return nil
	})
}

func (appConfig *AppConfig) updateMultisigAddresses(
	logger hclog.Logger,
	addresses map[string]BridgingAddresses) {
	appConfig.cardanoChainsMu.Lock()
	defer appConfig.cardanoChainsMu.Unlock()

	for chainID, multiSigAddr := range addresses {
		if chainConfig, ok := appConfig.CardanoChains[chainID]; ok {
			chainConfig.BridgingAddresses.BridgingAddress = multiSigAddr.BridgingAddress
			chainConfig.BridgingAddresses.FeeAddress = multiSigAddr.FeeAddress

			logger.Info("successfully updated bridge address", "chainID", chainID)
		}
	}
}

// GetCardanoMultiSigAddress returns the bridging address of a cardano chain kept in the config
// (it is the only bridging address in reactor mode and it can be updated by validator change)
func (appConfig *AppConfig) GetCardanoMultiSigAddress(chainID string) string {
	appConfig.cardanoChainsMu.RLock()
	defer appConfig.cardanoChainsMu.RUnlock()

	if chainConfig, exists := appConfig.CardanoChains[chainID]; exists {
		return chainConfig.BridgingAddresses.BridgingAddress
	}

	return ""
}

func (appConfig *AppConfig) CreateEnabledChains() []string {
	var enabledChains []string

	appConfig.cardanoChainsMu.RLock()

	for chainID, cfg := range appConfig.CardanoChains {
		if cfg.IsEnabled {
			enabledChains = append(enabledChains, chainID)
		}
	}

	appConfig.cardanoChainsMu.RUnlock()

	appConfig.evmChainsMu.RLock()

	for chainID, cfg := range appConfig.EthChains {
		if cfg.IsEnabled {
			enabledChains = append(enabledChains, chainID)
		}
	}

	appConfig.evmChainsMu.RUnlock()

	appConfig.solanaChainsMu.RLock()

	for chainID, cfg := range appConfig.SolanaChains {
		if cfg.IsEnabled {
			enabledChains = append(enabledChains, chainID)
		}
	}

	appConfig.solanaChainsMu.RUnlock()

	appConfig.bitcoinChainsMu.RLock()

	for chainID, cfg := range appConfig.BitcoinChains {
		if cfg.IsEnabled {
			enabledChains = append(enabledChains, chainID)
		}
	}

	appConfig.bitcoinChainsMu.RUnlock()

	return enabledChains
}

func (config CardanoChainConfig) ToSendTxChainConfig(appConfig *AppConfig) (res sendtx.ChainConfig, err error) {
	txProvider, err := config.ChainSpecific.CreateTxProvider()
	if err != nil {
		return res, err
	}

	var (
		minUtxoValue, defaultMinFeeForBridging,
		minFeeForBridgingTokens, minOperationFeeAmount,
		minColCoinsAllowedToBridge uint64
		tokens map[uint16]sendtx.ApexToken
	)

	switch appConfig.RunMode {
	case common.ReactorMode:
		minUtxoValue = appConfig.ReactorBridgingSettings.MinUtxoChainValue[config.ChainID]
		defaultMinFeeForBridging = appConfig.ReactorBridgingSettings.MinChainFeeForBridging[config.ChainID].Uint64()
		tokens = map[uint16]sendtx.ApexToken{0: {FullName: cardanowallet.AdaTokenName}}
	case common.SkylineMode:
		minUtxoValue = appConfig.SkylineBridgingSettings.MinUtxoChainValue[config.ChainID]
		defaultMinFeeForBridging = appConfig.SkylineBridgingSettings.MinChainFeeForBridging[config.ChainID].Uint64()
		minFeeForBridgingTokens = appConfig.SkylineBridgingSettings.MinChainFeeForBridgingTokens[config.ChainID]
		minOperationFeeAmount = appConfig.SkylineBridgingSettings.MinOperationFee[config.ChainID].Uint64()
		minColCoinsAllowedToBridge = appConfig.SkylineBridgingSettings.MinColCoinsAllowedToBridge[config.ChainID].Uint64()

		dirTokens, err := appConfig.SkylineBridgingSettings.GetTokens(config.ChainID)
		if err != nil {
			return sendtx.ChainConfig{}, err
		}

		tokens = make(map[uint16]sendtx.ApexToken, len(dirTokens))
		for tokID, tok := range dirTokens {
			tokens[tokID] = sendtx.ApexToken{
				FullName:          tok.ChainSpecific,
				IsWrappedCurrency: tok.IsWrappedCurrency,
			}
		}
	default:
		return sendtx.ChainConfig{}, fmt.Errorf("run mode not supported: %v", appConfig.RunMode)
	}

	return sendtx.ChainConfig{
		CardanoCliBinary:           cardanowallet.ResolveCardanoCliBinary(config.ChainSpecific.CardanoCliBinaryName),
		TxProvider:                 txProvider,
		MultiSigAddr:               config.BridgingAddresses.BridgingAddress,
		TestNetMagic:               uint(config.NetworkMagic),
		TTLSlotNumberInc:           config.ChainSpecific.TTLSlotNumberInc,
		MinUtxoValue:               minUtxoValue,
		DefaultMinFeeForBridging:   defaultMinFeeForBridging,
		MinFeeForBridgingTokens:    minFeeForBridgingTokens,
		MinOperationFeeAmount:      minOperationFeeAmount,
		PotentialFee:               config.ChainSpecific.PotentialFee,
		MinColCoinsAllowedToBridge: minColCoinsAllowedToBridge,
		Tokens:                     tokens,
		ProtocolParameters:         nil,
		TreasuryAddress:            config.TreasuryAddress,
	}, nil
}

func (config EthChainConfig) ToSendTxChainConfig(
	appConfig *AppConfig,
) (sendtx.ChainConfig, error) {
	var (
		feeValue *big.Int
	)

	switch appConfig.RunMode {
	case common.ReactorMode:
		feeValue = appConfig.ReactorBridgingSettings.MinChainFeeForBridging[config.ChainID]
	case common.SkylineMode:
		feeValue = appConfig.SkylineBridgingSettings.MinChainFeeForBridging[config.ChainID]
	default:
		return sendtx.ChainConfig{}, fmt.Errorf("run mode not supported: %v", appConfig.RunMode)
	}

	return sendtx.ChainConfig{
		DefaultMinFeeForBridging: common.WeiToDfmCeil(feeValue).Uint64(),
	}, nil
}

func (config SolanaChainConfig) ToSendTxChainConfig(
	appConfig *AppConfig,
) (sendtx.ChainConfig, error) {
	return sendtx.ChainConfig{
		DefaultMinFeeForBridging: appConfig.SkylineBridgingSettings.MinChainFeeForBridging[config.ChainID].Uint64(),
	}, nil
}

func (config BitcoinChainConfig) ToSendTxChainConfig(
	appConfig *AppConfig,
) (sendtx.ChainConfig, error) {
	minFee, found := appConfig.SkylineBridgingSettings.GetMinBridgingFee(config.ChainID, false)
	if !found {
		return sendtx.ChainConfig{}, fmt.Errorf("no minimal fee for chain: %s", config.ChainID)
	}

	return sendtx.ChainConfig{
		DefaultMinFeeForBridging: minFee,
	}, nil
}

// currencyTokenName returns chainSpecific value of the currency token in the direction config
func currencyTokenName(chainID string) string {
	if common.IsBitcoinChainID(chainID) {
		return bitcointx.CurrencyTokenName
	}

	return cardanowallet.AdaTokenName
}

func (settings SkylineBridgingSettings) GetMinBridgingFee(chainID string, isNativeToken bool) (
	fee uint64, found bool,
) {
	if isNativeToken && !common.IsSolanaChainID(chainID) && !common.IsBitcoinChainID(chainID) {
		fee, found = settings.MinChainFeeForBridgingTokens[chainID]
	} else {
		var feeBigInt *big.Int

		feeBigInt, found = settings.MinChainFeeForBridging[chainID]
		if found {
			fee = feeBigInt.Uint64()
		}
	}

	return fee, found
}

func (settings SkylineBridgingSettings) GetDirConfig(chainID string) (*DirectionConfig, error) {
	dirConfig, ok := settings.DirectionConfig[chainID]
	if !ok {
		return nil, fmt.Errorf("no direction config defined for chain: %s", chainID)
	}

	return &dirConfig, nil
}

func (settings SkylineBridgingSettings) GetCurrencyID(chainID string) (uint16, error) {
	dirConfig, err := settings.GetDirConfig(chainID)
	if err != nil {
		return 0, err
	}

	for id, token := range dirConfig.Tokens {
		if token.ChainSpecific == currencyTokenName(chainID) {
			return id, nil
		}
	}

	return 0, fmt.Errorf("no currency token defined for chain: %s", chainID)
}

func (settings SkylineBridgingSettings) GetTokens(chainID string) (map[uint16]Token, error) {
	dirConfig, err := settings.GetDirConfig(chainID)
	if err != nil {
		return nil, err
	}

	return dirConfig.Tokens, nil
}
func (settings SkylineBridgingSettings) GetTokenPair(
	srcChainID, destChainID string,
	srcTokenID uint16,
) (*TokenPair, error) {
	dirConfig, err := settings.GetDirConfig(srcChainID)
	if err != nil {
		return nil, err
	}

	tokenPairs, pathExists := dirConfig.DestinationChain[destChainID]
	if !pathExists {
		return nil, fmt.Errorf("no bridging path from source chain %s to destination chain %s",
			srcChainID, destChainID)
	}

	for _, tokenPair := range tokenPairs {
		if tokenPair.SourceTokenID == srcTokenID {
			return &tokenPair, nil
		}
	}

	return nil, fmt.Errorf("no bridging path from source chain %s to destination chain %s with token ID %d",
		srcChainID, destChainID, srcTokenID)
}

func (appConfig *AppConfig) validateDirectionConfig() error {
	settings := appConfig.SkylineBridgingSettings

	if len(settings.EcosystemTokens) == 0 {
		return fmt.Errorf("no ecosystem tokens")
	}

	ecosystemTokensMap := make(map[uint16]string, len(settings.EcosystemTokens))

	for _, tok := range settings.EcosystemTokens {
		if tok.ID == 0 {
			return fmt.Errorf("found ecosystem token with id zero")
		}

		ecosystemTokensMap[tok.ID] = tok.Name
	}

	allChains := make([]string, 0, len(appConfig.CardanoChains)+len(appConfig.EthChains)+
		len(appConfig.SolanaChains)+len(appConfig.BitcoinChains))
	for _, cc := range appConfig.CardanoChains {
		allChains = append(allChains, cc.ChainID)
	}

	for _, ec := range appConfig.EthChains {
		allChains = append(allChains, ec.ChainID)
	}

	for _, sc := range appConfig.SolanaChains {
		allChains = append(allChains, sc.ChainID)
	}

	for _, bc := range appConfig.BitcoinChains {
		allChains = append(allChains, bc.ChainID)
	}

	for _, chainID := range allChains {
		dirConfig, ok := settings.DirectionConfig[chainID]
		if !ok {
			return fmt.Errorf("direction config not found for chain: %s", chainID)
		}

		if len(dirConfig.Tokens) == 0 {
			return fmt.Errorf("direction config for chain: %s, has no tokens defined", chainID)
		}

		var foundCurrency bool

		for tokID, tok := range dirConfig.Tokens {
			if tok.ChainSpecific == currencyTokenName(chainID) {
				foundCurrency = true
			}

			if _, ok := ecosystemTokensMap[tokID]; !ok {
				return fmt.Errorf("tokenID: %v for chain %s not found in ecosystem tokens", tokID, chainID)
			}
		}

		if !foundCurrency {
			return fmt.Errorf("currency token not found in direction config for chain: %s", chainID)
		}
	}

	for _, cc := range appConfig.CardanoChains {
		dirConfig := settings.DirectionConfig[cc.ChainID]

		for _, tok := range dirConfig.Tokens {
			if tok.ChainSpecific != cardanowallet.AdaTokenName {
				if _, err := cardanowallet.NewTokenWithFullNameTry(tok.ChainSpecific); err != nil {
					return fmt.Errorf("invalid cardano token %s in direction config for chain: %s",
						tok.ChainSpecific, cc.ChainID)
				}
			}
		}
	}

	for _, ec := range appConfig.EthChains {
		dirConfig := settings.DirectionConfig[ec.ChainID]

		for _, tok := range dirConfig.Tokens {
			if tok.ChainSpecific != cardanowallet.AdaTokenName {
				if len(tok.ChainSpecific) == 0 || !goEthCommon.IsHexAddress(tok.ChainSpecific) {
					return fmt.Errorf("invalid eth token contract addr %s in direction config for chain: %s",
						tok.ChainSpecific, ec.ChainID)
				}
			}
		}
	}

	for _, sc := range appConfig.SolanaChains {
		dirConfig := settings.DirectionConfig[sc.ChainID]

		for _, tok := range dirConfig.Tokens {
			if tok.ChainSpecific != cardanowallet.AdaTokenName {
				err := solanawallet.ValidateAddress(tok.ChainSpecific, true)
				if len(tok.ChainSpecific) == 0 || err != nil {
					return fmt.Errorf("invalid solana token address %s in direction config for chain: %s",
						tok.ChainSpecific, sc.ChainID)
				}
			}
		}
	}

	for _, bc := range appConfig.BitcoinChains {
		dirConfig := settings.DirectionConfig[bc.ChainID]

		for _, tok := range dirConfig.Tokens {
			if tok.ChainSpecific != bitcointx.CurrencyTokenName {
				if _, err := runes.ParseRuneID(tok.ChainSpecific); err != nil {
					return fmt.Errorf("invalid rune id %s in direction config for chain: %s",
						tok.ChainSpecific, bc.ChainID)
				}
			}
		}
	}

	for _, srcChainID := range allChains {
		srcDirConfig := settings.DirectionConfig[srcChainID]

		for dstChainID, tokenPairs := range srcDirConfig.DestinationChain {
			dstDirConfig, ok := settings.DirectionConfig[dstChainID]
			if !ok {
				return fmt.Errorf("direction config not found for chain: %s", dstChainID)
			}

			for _, tokenPair := range tokenPairs {
				if _, ok := ecosystemTokensMap[tokenPair.SourceTokenID]; !ok {
					return fmt.Errorf("tokenPair tokenID: %v not found in ecosystem tokens",
						tokenPair.SourceTokenID)
				}

				if _, ok := ecosystemTokensMap[tokenPair.DestinationTokenID]; !ok {
					return fmt.Errorf("tokenPair tokenID: %v not found in ecosystem tokens",
						tokenPair.DestinationTokenID)
				}

				if _, ok := srcDirConfig.Tokens[tokenPair.SourceTokenID]; !ok {
					return fmt.Errorf(
						"tokenPair tokenID: %v not found in direction config tokens for chain: %s",
						tokenPair.SourceTokenID, srcChainID)
				}

				if _, ok := dstDirConfig.Tokens[tokenPair.DestinationTokenID]; !ok {
					return fmt.Errorf(
						"tokenPair tokenID: %v not found in direction config tokens for chain: %s",
						tokenPair.DestinationTokenID, dstChainID)
				}
			}
		}
	}

	return nil
}

func parseBigInt(
	logger hclog.Logger, value string, logMsg string, logFields ...any,
) *big.Int {
	if bigIntValue, ok := new(big.Int).SetString(value, 10); ok {
		return bigIntValue
	}

	logger.Error(logMsg, append(logFields, "value", value)...)

	return big.NewInt(0)
}

func parseBigIntMap(
	logger hclog.Logger,
	input map[string]string,
	logMsg string,
) map[string]*big.Int {
	result := make(map[string]*big.Int, len(input))

	for chainID, value := range input {
		result[chainID] = parseBigInt(
			logger, value, logMsg, "chainID", chainID,
		)
	}

	return result
}
