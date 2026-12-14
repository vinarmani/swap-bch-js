const { getConfig, getKey, run } = require('./common');
const { threshold, signMessage } = require('./contracts');
const wager = require('./wager');

const getTerm = (terms, term) => terms.find(({ name }) => name === term).value;

run(async () => {
    const blockHeight = 635885;
    const price = 245 * 100; // Gives price in total cents

    // Make sure that e2e.json exists, then sign the price as the oracle
    const oracleKey = getKey(getConfig().wifArray[3]);
    const priceMessage = threshold.message(blockHeight, price);

    await wager({
        version: 'threshold',
        partyIndex: 0, // "gt" : price is greater than threshold in oracle message

        oracle: {
            name: 'EXAMPLE_PRICE',
            data: {
                type: 'price',
                data: {
                    currency: 'usd',
                    rate: price,
                    decimals: 2,
                    height: blockHeight,
                    messages: [
                        {
                            id: 'cashscript_priceoracle',
                            message: priceMessage.toString('hex'),
                            signature: signMessage(priceMessage, oracleKey).toString('hex')
                        }
                    ]
                },
                contracts: {
                    jeton: {
                        threshold: {
                            parties: [
                                { name: 'gt', weight: 1 },
                                { name: 'lte', weight: 1 }
                            ],
                            terms: [
                                { name: 'oraclePubKey', type: 'bytes', value: oracleKey.getPublicKey('hex') },
                                { name: 'threshold', type: 'uint32_t' },
                                { name: 'nLockTime', type: 'uint32_t' }
                            ]
                        }
                    }
                }
            }
        },

        fillTerms: ([oraclePubKey, price, nLockTime]) => [
            { ...oraclePubKey, value: null }, // Since value is defined by oracle, can be left out of Signal to save space
            { ...price, value: 24600 }, // Price (in cents)
            { ...nLockTime, value: 635880 } // Blockheight in oracle message must be greater than this (it is in oracle Signal above)
        ],

        buildScript: (_, terms, [gt, lte]) => threshold.build({
            oraclePubKey: getTerm(terms, 'oraclePubKey'),
            threshold: getTerm(terms, 'threshold'),
            parties: { gt: { pubKeyHash: gt }, lte: { pubKeyHash: lte } }
        }),

        check(parsed, { parties }, terms, pubKeyHash) {
            if (parsed.oraclePubKey !== getTerm(terms, 'oraclePubKey'))
                throw new Error('Oracle public key does not match oracle data');
            if (parsed.threshold !== getTerm(terms, 'threshold'))
                throw new Error('Threshold does not match offer signal');
            if (parsed.parties[parties[this.partyIndex].name].pubKeyHash !== pubKeyHash)
                throw new Error('Incorrect public key used for offering party. Does not match offer signal');
        },

        // In the case of this example (price oracle), the data in the original oracle signal is sufficient
        async getWinningMessage({ oracleBfp }) {
            const { data } = await wager.downloadJson(oracleBfp);
            const { message, signature } = data.messages.find(({ id }) => id === 'cashscript_priceoracle');
            return {
                message: Buffer.from(message, 'hex'),
                signature: Buffer.from(signature, 'hex'),
                locktime: data.height // This is actually part of the message itself
            };
        }
    });
});
