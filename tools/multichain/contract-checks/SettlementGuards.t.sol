// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.31;

import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {
    AlphaForgeStrategyVault,
    AlphaForgeStockReserve,
    AlphaForgeStrategyReferenceFeed
} from "src/launch-vault/AlphaForgeStrategyVault.sol";
import {AlphaForgeTestUSDC} from "src/AlphaForgeTestAsset.sol";
import {StrategyPass} from "src/StrategyPass.sol";
import {PassLocker} from "src/PassLocker.sol";
import {AlphaForgeFairLaunch} from "src/market/AlphaForgeFairLaunch.sol";
import {AlphaForgePassFactory} from "src/market/AlphaForgePassFactory.sol";
import {AlphaForgePassPool} from "src/market/AlphaForgePassPool.sol";
import {AlphaForgeClaimReserve} from "src/market/AlphaForgeClaimReserve.sol";
import {AlphaForgeMarketRouter} from "src/market/AlphaForgeMarketRouter.sol";
import {AlphaForgeNativeReserve} from "src/market/AlphaForgeNativeReserve.sol";
import {MarketTypes} from "src/market/MarketTypes.sol";
import {ConfigurableAsset} from "test/mocks/ConfigurableAsset.sol";
import {ReentrantAsset} from "test/mocks/ReentrantAsset.sol";

interface TestVm {
    function deal(address to, uint256 amount) external;
    function warp(uint256 timestamp) external;
    function prank(address sender) external;
    function expectRevert(bytes calldata reason) external;
    function computeCreateAddress(address deployer, uint256 nonce) external pure returns (address);
    function mockCall(address target, bytes calldata data, bytes calldata result) external;
}

// Only the fixtures expose this harmless entry. It uses the inherited OpenZeppelin guard.
interface GuardCheck {
    function checkpoint() external;
}

contract ObservedStrategy is AlphaForgeStrategyVault, GuardCheck {
    constructor(Configuration memory c) AlphaForgeStrategyVault(c) {}
    function checkpoint() external nonReentrant {}
}

contract ObservedLaunch is AlphaForgeFairLaunch, GuardCheck {
    constructor(Configuration memory c) AlphaForgeFairLaunch(c) {}
    function checkpoint() external nonReentrant {}
}

abstract contract SettlementChecks {
    TestVm internal constant vm = TestVm(address(uint160(uint256(keccak256("hevm cheat code")))));

    function expectReason(string memory message) internal {
        vm.expectRevert(abi.encodeWithSignature("Error(string)", message));
    }

    function assertGuard(GuardCheck observed) internal {
        try observed.checkpoint() {
            revert("guard absent during settlement");
        } catch (bytes memory reason) {
            require(
                keccak256(reason)
                    == keccak256(abi.encodeWithSelector(ReentrancyGuard.ReentrancyGuardReentrantCall.selector)),
                "unexpected rejection"
            );
        }
    }
}

contract StrategyGuardTest is SettlementChecks {
    ReentrantAsset private cash;
    ConfigurableAsset private stock;
    AlphaForgeStockReserve private venue;
    ObservedStrategy private vault;

    function setUp() public {
        vm.warp(1000);
        cash = new ReentrantAsset("Test cash", "CASH", 6, 100e6, address(this));
        stock = new ConfigurableAsset("Test stock", "STOCK", 18, 10 ether, address(this));
        AlphaForgeStrategyReferenceFeed feed = new AlphaForgeStrategyReferenceFeed(address(this), "fixture");
        feed.update(100e6, 1000, "price");
        feed.updateSession(1000, 2000, 1000, "session");
        venue = new AlphaForgeStockReserve(address(this), address(cash), address(stock), address(feed), 30);
        stock.approve(address(venue), 10 ether);
        venue.fund(address(stock), 10 ether);
        StrategyPass pass = new StrategyPass("Test pass", "PASS", "fixture", 100 ether, address(this));
        vault = new ObservedStrategy(
            AlphaForgeStrategyVault.Configuration(
                address(this),
                address(this),
                address(pass),
                address(cash),
                address(stock),
                address(0xB0B),
                address(venue),
                address(feed),
                "fixture",
                30
            )
        );
        cash.approve(address(vault), 100e6);
        pass.approve(address(vault), 100 ether);
        vault.deposit(100e6);
        vault.checkpoint();
        cash.configureCallback(address(this), abi.encodeCall(this.observeTransfer, ()));
    }

    function observeTransfer() external {
        require(msg.sender == address(cash), "fixture only");
        assertGuard(vault);
    }

    function _check(uint256 spent, uint256 position, uint256 version) private {
        vault.checkpoint();
        require(vault.executionVersion() == version && vault.totalBuyUsdc() == spent, "execution");
        require(
            vault.trackedPosition(address(stock)) == position && stock.balanceOf(address(vault)) == position, "stock"
        );
        require(vault.positionCostUsdc() == position * 100e6 / 1 ether && vault.realizedTradingPnl() == 0, "basis");
        uint256 remaining = position == 0 ? 100e6 : 0;
        require(vault.trackedUsdcBalance() == remaining && cash.balanceOf(address(vault)) == remaining, "cash");
        require(
            cash.balanceOf(address(venue)) == 100e6 - remaining
                && stock.balanceOf(address(venue)) == 10 ether - position,
            "venue"
        );
        require(
            vault.principalBasis() == 100e6 && PassLocker(vault.passLocker()).lockedBalance() == 100 ether, "principal"
        );
        require(
            cash.allowance(address(vault), address(venue)) == 0 && stock.allowance(address(vault), address(venue)) == 0,
            "approval"
        );
    }

    function test_TradeGuardAndBalances() public {
        vault.execute(true, 100e6, 1 ether, 1010, 0);
        require(cash.callbackAttempted() && cash.callbackSucceeded(), "buy observation missing");
        _check(100e6, 1 ether, 1);
        cash.configureCallback(address(this), abi.encodeCall(this.observeTransfer, ()));
        vault.execute(false, 1 ether, 100e6, 1010, 1);
        require(cash.callbackAttempted() && cash.callbackSucceeded(), "sell observation missing");
        _check(100e6, 0, 2);
    }

    function test_TradeShortDeliveryRollsBack() public {
        stock.setTransferFee(1);
        try vault.execute(true, 100e6, 1 ether, 1010, 0) {
            revert("inexact delivery");
        } catch Error(string memory reason) {
            require(keccak256(bytes(reason)) == keccak256("TRANSFER_MISMATCH"), "wrong cause");
        }
        _check(0, 0, 0);
    }

    function test_GrantNaturalExpiryAndDeadline() public {
        address executor = address(0xE001);
        AlphaForgeStrategyVault.ExecutorGrant memory grant =
            AlphaForgeStrategyVault.ExecutorGrant(executor, 999, 100e6, 100e6, 100);
        expectReason("GRANT");
        vault.configureExecutor(grant);
        grant.expiresAt = 1000;
        expectReason("GRANT");
        vault.configureExecutor(grant);
        _check(0, 0, 0);
        grant.expiresAt = 1010;
        vault.configureExecutor(grant);
        vm.warp(1009);
        expectReason("EXECUTOR_PERMISSION");
        vm.prank(executor);
        vault.execute(true, 100e6, 1 ether, 1011, 1);
        _check(0, 0, 1);
        vm.prank(executor);
        vault.execute(true, 100e6, 1 ether, 1010, 1);
        _check(100e6, 1 ether, 2);

        // At expiry the order itself is still timely. No revoke or stale quote is involved.
        for (uint64 nowAt = 1010; nowAt <= 1011; ++nowAt) {
            vm.warp(nowAt);
            expectReason("EXECUTOR_PERMISSION");
            vm.prank(executor);
            vault.execute(false, 1 ether, 100e6, nowAt, 2);
            _check(100e6, 1 ether, 2);
        }
        vault.execute(false, 1 ether, 100e6, 1011, 2);
        _check(100e6, 0, 3);
    }
}

// The local quote fixture acknowledges consumption without a signer or external feed.
// The inherited subscription, PASS delivery and factory/pool settlement are real.
contract LaunchGuardTest is SettlementChecks {
    AlphaForgeTestUSDC public usdc;
    AlphaForgePassFactory public factory;
    ConfigurableAsset private pass;
    ObservedLaunch private launch;
    bool private consumed;
    address private constant LP_OWNER = address(0xA11CE);

    function ready() external pure returns (bool) {
        return true;
    }

    function tradingRouter() external view returns (address) {
        return address(this);
    }

    function authorizedRouter(address router) external view returns (bool) {
        return router == address(launch);
    }

    function consumeMintQuote(MarketTypes.NativeQuote calldata, bytes calldata, address payer, uint256 amount)
        external
    {
        require(
            msg.sender == address(launch) && !consumed && payer == address(this) && amount == 500_000 ether,
            "fixture only"
        );
        assertGuard(launch);
        consumed = true;
    }

    function setUp() public {
        vm.deal(address(this), 1 ether);
        usdc = new AlphaForgeTestUSDC(250_000e6, address(this));
        pass = new ConfigurableAsset("Test pass", "PASS", 18, 1_000_000 ether, address(this));
        factory = new AlphaForgePassFactory(address(this), address(usdc));
        launch = new ObservedLaunch(
            AlphaForgeFairLaunch.Configuration(
                address(this), address(pass), address(usdc), address(factory), address(this), LP_OWNER
            )
        );
        factory.configureInitializer(address(pass), address(launch));
        pass.transfer(address(launch), 1_000_000 ether);
        usdc.transfer(address(launch), 250_000e6);
        launch.openMint();
        launch.checkpoint();
    }

    function _quote() private view returns (MarketTypes.NativeQuote memory q) {
        q.pass = address(pass);
        q.payer = address(this);
        q.router = address(launch);
        q.ethAmount = 1 ether;
        q.deadline = uint64(block.timestamp + 30);
    }

    function test_SubscriptionGuardAndLaunch() public {
        uint256 beforePayment = launch.PROCEEDS_RECIPIENT().balance;
        launch.subscribeEth{value: 1 ether}(500_000 ether, _quote(), "");
        launch.checkpoint();
        require(
            consumed && launch.sold() == 500_000 ether && launch.state() == AlphaForgeFairLaunch.State.LAUNCHED,
            "launch"
        );
        require(address(this).balance == 0 && launch.PROCEEDS_RECIPIENT().balance == beforePayment + 1 ether, "payment");
        require(pass.balanceOf(address(this)) == 500_000 ether && pass.balanceOf(address(launch)) == 0, "delivery");
        AlphaForgePassPool pool = AlphaForgePassPool(launch.pool());
        require(pool.reservePass() == 500_000 ether && pool.reserveUsdc() == 250_000e6, "reserves");
        require(
            pass.balanceOf(address(pool)) == pool.reservePass() && usdc.balanceOf(address(pool)) == pool.reserveUsdc(),
            "inventory"
        );
        require(pool.balanceOf(LP_OWNER) == launch.lpShares() && launch.lpShares() > 0, "LP");
        require(
            pass.allowance(address(launch), address(factory)) == 0
                && usdc.allowance(address(launch), address(factory)) == 0,
            "approval"
        );
    }

    function test_SubscriptionShortDeliveryRollsBack() public {
        pass.setTransferFee(1);
        uint256 beforePayment = launch.PROCEEDS_RECIPIENT().balance;
        try launch.subscribeEth{value: 1 ether}(500_000 ether, _quote(), "") {
            revert("inexact delivery");
        } catch Error(string memory reason) {
            require(keccak256(bytes(reason)) == keccak256("DELIVERY_MISMATCH"), "wrong cause");
        }
        launch.checkpoint();
        require(!consumed && launch.sold() == 0 && launch.state() == AlphaForgeFairLaunch.State.MINTING, "state");
        require(address(this).balance == 1 ether && launch.PROCEEDS_RECIPIENT().balance == beforePayment, "payment");
        require(pass.balanceOf(address(this)) == 0 && pass.balanceOf(address(launch)) == 1_000_000 ether, "delivery");
        require(usdc.balanceOf(address(launch)) == 250_000e6 && factory.getPool(address(pass)) == address(0), "pool");
    }

    function test_WrongLpReportRollsBack() public {
        // The test pool reports the expected reserves but holds no shares for LP_OWNER.
        AlphaForgePassPool pool = new AlphaForgePassPool(address(pass), address(usdc), LP_OWNER);
        vm.mockCall(address(pool), abi.encodeCall(pool.initialized, ()), abi.encode(true));
        vm.mockCall(address(pool), abi.encodeCall(pool.getReserves, ()), abi.encode(500_000 ether, 250_000e6));
        vm.mockCall(
            address(factory), abi.encodeCall(factory.createPool, (address(pass), LP_OWNER)), abi.encode(pool, 1)
        );
        uint256 proceeds = launch.PROCEEDS_RECIPIENT().balance;
        expectReason("LAUNCH_VALIDATION");
        launch.subscribeEth{value: 1 ether}(500_000 ether, _quote(), "");
        require(
            !consumed && address(this).balance == 1 ether && launch.PROCEEDS_RECIPIENT().balance == proceeds, "payment"
        );
        require(
            launch.state() == AlphaForgeFairLaunch.State.MINTING && launch.sold() == 0 && launch.pool() == address(0),
            "state"
        );
        require(
            pass.balanceOf(address(launch)) == 1_000_000 ether && usdc.balanceOf(address(launch)) == 250_000e6,
            "inventory"
        );
        require(
            pass.allowance(address(launch), address(factory)) == 0
                && usdc.allowance(address(launch), address(factory)) == 0,
            "approval"
        );
    }
}

// The fixed-rate fixture isolates the real router and PASS pool from signed conversion quotes.
contract TestConversion {
    ConfigurableAsset public immutable usdc;
    address payable private immutable buyer;
    uint256 private constant RATE = 100e6;

    constructor(ConfigurableAsset cash) {
        buyer = payable(msg.sender);
        usdc = cash;
    }

    function convertBuy(MarketTypes.NativeQuote calldata, bytes calldata) external payable returns (uint256 amount) {
        amount = msg.value * RATE / 1 ether;
        require(usdc.transfer(msg.sender, amount), "fixture payment");
    }

    function convertSell(MarketTypes.NativeQuote calldata, bytes calldata, uint256 amount)
        external
        returns (uint256 out)
    {
        require(usdc.transferFrom(msg.sender, address(this), amount), "fixture receipt");
        out = amount * 1 ether / RATE;
        (bool ok,) = buyer.call{value: out}("");
        require(ok, "fixture return");
    }
}

contract MarketGuardTest is SettlementChecks {
    ConfigurableAsset private cash;
    ConfigurableAsset private pass;
    AlphaForgePassFactory private factory;
    address private constant LP_OWNER = address(0xA11CE);

    receive() external payable {}

    function setUp() public {
        cash = new ConfigurableAsset("Test cash", "CASH", 6, 500_000e6, address(this));
        pass = new ConfigurableAsset("Test pass", "PASS", 18, 1_000_000 ether, address(this));
        factory = new AlphaForgePassFactory(address(this), address(cash));
        factory.configureInitializer(address(pass), address(this));
        cash.approve(address(factory), 250_000e6);
        pass.approve(address(factory), 500_000 ether);
    }

    function test_ClaimFundingShortReceiptAndRecovery() public {
        AlphaForgeClaimReserve claims = new AlphaForgeClaimReserve(address(this), address(cash), address(0xB0B));
        cash.transfer(address(claims), 7);
        cash.approve(address(claims), 100_000e6);
        uint256 beforeCash = cash.balanceOf(address(this));
        cash.configure(false, false, false, 1);
        expectReason("TRANSFER_MISMATCH");
        claims.fund(100_000e6);
        require(cash.balanceOf(address(claims)) == 7 && cash.balanceOf(address(this)) == beforeCash, "short funding");
        require(cash.allowance(address(this), address(claims)) == 100_000e6 && !claims.claimsOpened(), "rollback");
        expectReason("CLAIM_PREFUND_REQUIRED");
        claims.openClaims();
        cash.configure(false, false, false, 0);
        claims.fund(100_000e6);
        claims.openClaims();
        require(
            claims.claimsOpened() && claims.totalClaims() == 0 && cash.balanceOf(address(claims)) == 100_000e6 + 7,
            "recovery"
        );
        require(
            cash.balanceOf(address(this)) == beforeCash - 100_000e6
                && cash.allowance(address(this), address(claims)) == 0,
            "funded once"
        );
    }

    function test_PrefundCannotChangeInitialShares() public {
        address predicted = vm.computeCreateAddress(address(factory), 1);
        cash.transfer(predicted, 17e6);
        pass.transfer(predicted, 31 ether);
        (address created, uint256 shares) = factory.createPool(address(pass), LP_OWNER);
        AlphaForgePassPool pool = AlphaForgePassPool(created);
        require(created == predicted && pool.initialLpRecipient() == LP_OWNER, "identity");
        require(cash.balanceOf(created) == 250_017e6 && pass.balanceOf(created) == 500_031 ether, "extra funds");
        require(pool.reserveUsdc() == 250_000e6 && pool.reservePass() == 500_000 ether, "accounted reserves");
        uint256 product = 500_000 ether * 250_000e6;
        require(shares * shares <= product && (shares + 1) * (shares + 1) > product, "initial share rounding");
        require(
            pool.totalSupply() == shares && pool.balanceOf(LP_OWNER) == shares && pool.balanceOf(address(this)) == 0,
            "LP ownership"
        );
    }

    function test_InitialFundingShortReceiptRollsBack() public {
        for (uint256 i; i < 2; ++i) {
            ConfigurableAsset token = i == 0 ? pass : cash;
            token.configure(false, false, false, 1);
            expectReason("TRANSFER_MISMATCH");
            factory.createPool(address(pass), LP_OWNER);
            require(factory.getPool(address(pass)) == address(0), "pool registered");
            require(
                pass.balanceOf(address(this)) == 1_000_000 ether && cash.balanceOf(address(this)) == 500_000e6, "funds"
            );
            require(
                pass.allowance(address(this), address(factory)) == 500_000 ether
                    && cash.allowance(address(this), address(factory)) == 250_000e6,
                "allowance"
            );
            token.configure(false, false, false, 0);
        }
        (address created, uint256 shares) = factory.createPool(address(pass), LP_OWNER);
        require(shares > 0 && AlphaForgePassPool(created).balanceOf(LP_OWNER) == shares, "creation after recovery");
    }

    function _routerBalances(AlphaForgeMarketRouter router, AlphaForgePassPool pool) private view {
        require(cash.balanceOf(address(router)) == 7e6 && pass.balanceOf(address(router)) == 3 ether, "router tokens");
        require(address(router).balance == 2 ether, "router native");
        require(
            cash.allowance(address(router), address(pool)) == 0 && pass.allowance(address(router), address(pool)) == 0,
            "pool approvals"
        );
        require(cash.allowance(address(router), address(router.reserve())) == 0, "conversion approval");
        require(
            cash.balanceOf(address(pool)) == pool.reserveUsdc() && pass.balanceOf(address(pool)) == pool.reservePass(),
            "pool accounting"
        );
    }

    function test_NonzeroRouterBalancesSurviveBuySellAndRejection() public {
        (address created,) = factory.createPool(address(pass), LP_OWNER);
        AlphaForgePassPool pool = AlphaForgePassPool(created);
        TestConversion conversion = new TestConversion(cash);
        AlphaForgeMarketRouter router =
            new AlphaForgeMarketRouter(factory, AlphaForgeNativeReserve(address(conversion)));
        cash.transfer(address(conversion), 100e6);
        cash.transfer(address(router), 7e6);
        pass.transfer(address(router), 3 ether);
        vm.deal(address(router), 2 ether);
        vm.deal(address(this), 1 ether);
        uint256 initial = pass.balanceOf(address(this));
        MarketTypes.NativeQuote memory q;
        q.router = address(router);
        q.payer = address(this);
        q.operation = MarketTypes.BUY;
        q.pass = address(pass);
        q.amountIn = q.ethAmount = 1 ether;
        q.usdcAmount = 100e6;
        (q.minOut,) = pool.quoteBuy(q.usdcAmount);
        q.deadline = uint64(block.timestamp + 30);
        cash.setTransferFee(1);
        expectReason("TRANSFER_MISMATCH");
        router.buyNative{value: 1 ether}(q, "");
        _routerBalances(router, pool);
        require(
            address(this).balance == 1 ether && pass.balanceOf(address(this)) == initial
                && address(conversion).balance == 0 && cash.balanceOf(address(conversion)) == 100e6,
            "buy rollback"
        );
        cash.setTransferFee(0);
        uint256 bought = router.buyNative{value: 1 ether}(q, "");
        require(bought == q.minOut && bought > 0 && pass.balanceOf(address(this)) == initial + bought, "buy receipt");
        require(address(conversion).balance == 1 ether && cash.balanceOf(address(conversion)) == 0, "buy funding");
        _routerBalances(router, pool);
        q.operation = MarketTypes.SELL;
        q.amountIn = bought;
        (q.usdcAmount,) = pool.quoteSell(bought);
        q.minOut = q.ethAmount = q.usdcAmount * 1 ether / 100e6;
        pass.approve(address(router), bought);
        pass.configure(false, false, false, 1);
        expectReason("TRANSFER_MISMATCH");
        router.sellNative(q, "");
        _routerBalances(router, pool);
        require(
            pass.balanceOf(address(this)) == initial + bought
                && pass.allowance(address(this), address(router)) == bought,
            "sell rollback"
        );
        require(
            address(this).balance == 0 && address(conversion).balance == 1 ether
                && cash.balanceOf(address(conversion)) == 0,
            "sell funding"
        );
        pass.configure(false, false, false, 0);
        uint256 paid = router.sellNative(q, "");
        _routerBalances(router, pool);
        require(paid == q.minOut && paid > 0 && address(this).balance == paid, "payout");
        require(
            cash.balanceOf(address(conversion)) == q.usdcAmount && pass.balanceOf(address(this)) == initial
                && address(conversion).balance == 1 ether - paid && pass.allowance(address(this), address(router)) == 0,
            "sell receipt"
        );
    }
}
