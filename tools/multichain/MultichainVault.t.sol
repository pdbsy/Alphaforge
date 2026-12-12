// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.31;

import {AlphaForgeVault} from "src/AlphaForgeVault.sol";
import {AlphaForgeTestUSDC} from "src/AlphaForgeTestAsset.sol";
import {StrategyPass} from "src/StrategyPass.sol";
import {PassLocker} from "src/PassLocker.sol";

interface MultichainVm {
    function envExists(string calldata key) external view returns (bool);
    function envBytes(string calldata key) external view returns (bytes memory);
    function startPrank(address sender) external;
    function stopPrank() external;
}

contract MultichainVaultTest {
    MultichainVm private constant VM = MultichainVm(address(uint160(uint256(keccak256("hevm cheat code")))));
    string private constant REQUEST = "AF_MULTICHAIN_REQUEST";
    uint256 private constant SCALE = 1e12;

    struct Request {
        uint256 chainId;
        address owner;
        bytes32 strategy;
        bool deposit;
        uint256 amount;
        uint256 cash;
        uint256 availablePass;
        uint256 locked;
    }

    event log_bytes32(bytes32 value);
    event log_uint(uint256 value);

    function test_MultichainVault() public {
        if (!VM.envExists(REQUEST)) {
            _execute(Request(block.chainid, address(0xA11CE), "TSLA", true, 1, 40e6, 75e6, 25e6));
            _execute(Request(block.chainid, address(0xB0B), "AMZN", false, 25e6, 0, 0, 25e6));
            return;
        }
        Request memory r = abi.decode(VM.envBytes(REQUEST), (Request));
        require(r.chainId == block.chainid, "chain mismatch");
        require(
            r.chainId == 97 || r.chainId == 1952 || r.chainId == 11155111 || r.chainId == 998 || r.chainId == 46630,
            "unsupported chain"
        );
        require(r.strategy == "TSLA" || r.strategy == "AMZN", "unsupported strategy");
        bytes32 digest = keccak256(abi.encode(r));
        uint256 units = _execute(r);
        emit log_bytes32(digest);
        emit log_uint(units);
    }

    function _execute(Request memory r) private returns (uint256 units) {
        AlphaForgeTestUSDC usdc = new AlphaForgeTestUSDC(r.cash + r.locked, r.owner);
        StrategyPass pass =
            new StrategyPass("AlphaForge Pass", "PASS", r.strategy, (r.availablePass + r.locked) * SCALE, r.owner);
        // This local Vault has no tracked ETH or BTC positions.
        AlphaForgeVault vault = new AlphaForgeVault(
            r.owner,
            address(this),
            r.strategy,
            keccak256(abi.encode(r.chainId, r.strategy)),
            address(pass),
            address(usdc),
            address(0xE7),
            address(0xB7C)
        );

        VM.startPrank(r.owner);
        uint256 funding = r.locked + (r.deposit ? r.amount : 0);
        require(usdc.approve(address(vault), funding), "cash approval");
        require(pass.approve(address(vault), funding * SCALE), "pass approval");
        if (r.locked != 0) vault.deposit(r.locked);
        _check(r, usdc, pass, vault);

        uint256 beforeCall = gasleft();
        if (r.deposit) {
            vault.deposit(r.amount);
            units = beforeCall - gasleft();
            r.cash -= r.amount;
            r.availablePass -= r.amount;
            r.locked += r.amount;
        } else {
            vault.withdraw(r.amount);
            units = beforeCall - gasleft();
            r.cash += r.amount;
            r.availablePass += r.amount;
            r.locked -= r.amount;
        }
        VM.stopPrank();
        _check(r, usdc, pass, vault);
    }

    function _check(Request memory r, AlphaForgeTestUSDC usdc, StrategyPass pass, AlphaForgeVault vault) private view {
        PassLocker locker = PassLocker(vault.passLocker());
        require(vault.owner() == r.owner && locker.owner() == r.owner, "owner");
        require(vault.strategyId() == r.strategy && pass.strategyId() == r.strategy, "strategy");
        require(usdc.balanceOf(r.owner) == r.cash, "cash");
        require(pass.balanceOf(r.owner) == r.availablePass * SCALE, "available pass");
        require(vault.principalBasis() == r.locked && vault.withdrawableUsdc() == r.locked, "principal");
        require(vault.trackedUsdcBalance() == r.locked && usdc.balanceOf(address(vault)) == r.locked, "vault cash");
        require(locker.lockedBalance() == r.locked * SCALE, "locked pass");
        require(pass.balanceOf(address(locker)) == r.locked * SCALE, "escrow");
    }
}
