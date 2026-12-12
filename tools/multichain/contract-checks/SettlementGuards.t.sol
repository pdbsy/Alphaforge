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
import {MarketTypes} from "src/market/MarketTypes.sol";
import {ConfigurableAsset} from "test/mocks/ConfigurableAsset.sol";
import {ReentrantAsset} from "test/mocks/ReentrantAsset.sol";

interface TestVm {
    function deal(address to, uint256 amount) external;
    function warp(uint256 timestamp) external;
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
}
