const { getOutput, run } = require('./common');
const { escrow } = require('./contracts');
const wager = require('./wager');

// The referee's public key, and their signature of the message of the winner
const REFEREE_PUB_KEY = '02c3e42dd2a3806f1bc9a9f32c3a97b872ed03ce8a779242b8bf2dba636ce655b0';
const REFEREE_SIG = '304402202d435db55d497053e9b9fc7620985c99a8f7ff62d164446731473fddc1661baa02205f986222198947c0897aadc70982203a1ee6021a86aa9b0da57ca93e1a43fc8e';

run(() => wager({
    version: 'escrow',
    partyIndex: 1, // LAC wins

    oracle: {
        name: 'NBA-20200222-SAC-LAC',
        data: {
            type: 'event',
            data: {
                league: 'nba',
                date: '20200222',
                status: 'UNPLAYED',
                awayTeam: {
                    id: 'SAC',
                    name: 'Sacramento Kings',
                    logo: 'https://global.nba.com/media/img/teams/00/logos/SAC_logo.svg'
                },
                homeTeam: {
                    id: 'LAC',
                    name: 'Los Angeles Clippers',
                    logo: 'https://global.nba.com/media/img/teams/00/logos/LAC_logo.svg'
                }
            },
            contracts: {
                jeton: {
                    escrow: {
                        parties: [
                            { name: 'SAC Wins', message: 'NBA-20200222-SAC-LAC_SAC-WIN', weight: 1 },
                            { name: 'LAC Wins', message: 'NBA-20200222-SAC-LAC_LAC-WIN', weight: 1 }
                        ],
                        terms: [
                            { name: 'refereePubKey', type: 'bytes', value: REFEREE_PUB_KEY }
                        ]
                    }
                }
            }
        }
    },

    fillTerms: terms => terms,

    buildScript: ({ parties, terms }, _, pubKeyHashes) => escrow.build({
        refereePubKey: terms.find(({ name }) => name === 'refereePubKey').value,
        parties: parties.map(({ message }, i) => ({ message, pubKeyHash: pubKeyHashes[i] }))
    }),

    check(parsed, { parties, terms }, _, pubKeyHash) {
        if (parsed.refereePubKey !== terms.find(({ name }) => name === 'refereePubKey').value)
            throw new Error('Referee public key does not match oracle data');
        if (parsed.parties.length !== parties.length || parties.some(({ message }, i) => message !== parsed.parties[i].message))
            throw new Error('Party messages do not match oracle data');
        if (parsed.parties[this.partyIndex].pubKeyHash !== pubKeyHash)
            throw new Error('Incorrect public key used for offering party. Does not match offer signal');
    },

    async getWinningMessage({ oracleBfp, oracleWif }) {
        // Oracle broadcasts result, spending the baton (output 1) of its signal
        const baton = await getOutput(oracleBfp.replace('bitcoinfile:', ''), 1);
        const resultId = await wager.uploadJson(baton, oracleWif, 'NBA-20200222-SAC-LAC.result', {
            type: 'result',
            data: { finalScore: { awayTeam: 112, homeTeam: 103 } },
            contracts: {
                jeton: {
                    escrow: { message: 'NBA-20200222-SAC-LAC_SAC-WIN', refereeSig: REFEREE_SIG }
                }
            }
        });
        console.log('Oracle result Id: ', resultId);

        // The winner looks for the result
        const result = await wager.getOracleResult(oracleBfp);
        if (!result)
            throw new Error('There needs to be a result before winnings can be collected');
        const { message, refereeSig } = result.contracts.jeton.escrow;
        return { message: Buffer.from(message), signature: Buffer.from(refereeSig, 'hex') };
    }
}));
