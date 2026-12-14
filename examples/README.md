# SWaP Protocol Reference

## End-To-End Examples

This directory contains end-to-end examples for Exchange (Type 1), Escrow (Type 2), and Crowdfunding (Type 3) collaborative transactions as described in the [Signal, Watch, and Pay (SWaP) Protocol Specification](https://github.com/vinarmani/swap-protocol/blob/master/swap-protocol-spec.md).

Escrow (Type 2) examples simulate an on-chain oracle and use the [JSON Oracle Standard](https://github.com/vinarmani/swap-protocol/blob/master/json-oracle-standard.md).

To install the necessary dependencies required to run the files, simply execute the following commands:

#### For node.js
1. Clone the repository locally<br>
`git clone https://github.com/vinarmani/swap-bch-js.git`

2. Enter the newly created directory and run<br>
`cd swap-bch-js`<br>
`yarn install`

3. Navigate to the examples directory<br>
`cd examples`

4. Run one of the example scripts, noting any instructions delivered in error messages<br>
`node e2e_exchange.js` for exchange<br>
`node e2e_escrow.js` for escrow<br>
`node e2e_threshold.js` for threshold escrow<br>
`node e2e_cf.js` for crowdfund<br>

Note: These scripts all run on the mainnet of eCash (XEC). Set the environment variable `NODE_URL` to use your own bcash node.

`e2e_exchange.js` also needs some SLP tokens in the address of the offering party (the first in `wifArray`). It offers any it finds, or only those with the id in the environment variable `TOKEN_ID`.

The first time you run one of the scripts after install, a new set of wallets will be created for you automatically. WIF data for these wallets will be located in a newly created file named `e2e.json`. You will be given an address to fund and told the amount you need to send to the wallet. This amount is a few hundred XEC.

Upon running the script again, funds will be automatically distributed to each of the wallet addresses in amounts sufficient to complete the end to end tests. Any additional funds in these addresses are recollected when any end-to-end example script is run again and thus can be reused many times to run the tests.

### ECIES Encryption

The end-to-end examples all use Elliptic Curve Integrated Encryption Scheme to encrypt the Payment message data so that only the original Offering Party can read the Payment message. This is completely optional, but it does provide an additional level of privacy for transactions. In the case of an encoded Payment message, the valid private key, in WIF format, must be passed as an argument to the [Swp.downloadTx() method](https://github.com/vinarmani/swap-bch-js/blob/master/lib/swp.js). If no WIF argument is passed, the Payment message is assumed to not be encrypted.
