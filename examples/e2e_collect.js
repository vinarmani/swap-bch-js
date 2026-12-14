// This collects funds from addresses used in tests and then redistributes them as necessary
const { getConfig, getKey, getAddress, getTotal, getByteCount, getXecUtxos, buildTx, broadcast } = require('./common');

module.exports = async function () {
    const config = getConfig();
    const collectKey = getKey(config.collectWif);
    const collectAddress = getAddress(collectKey);
    const keys = config.wifArray.map(getKey);
    const addresses = keys.map(getAddress);

    console.log('Getting UTXOs and excluding SLP UTXOs...');
    const inputs = [];
    for (const key of keys) {
        for (const utxo of await getXecUtxos(getAddress(key)))
            inputs.push({ ...utxo, key });
    }

    if (inputs.length > 0) {
        console.log('Building and broadcasting collection tx...');
        const value = getTotal(inputs) - getByteCount(inputs.length, 1) - 20; // add padding for miner fee
        console.log('Collection txid:', await broadcast(buildTx(inputs, [{ address: collectAddress, value }])));
    }

    console.log('Redistributing funds back to addresses...');
    const utxos = await getXecUtxos(collectAddress);
    const total = getTotal(utxos);
    console.log('Total funds available to distribute:', total);

    const outputs = [];
    // First three addresses get 4 outputs of 1000 sats each
    for (let i = 0; i < 3; i++) {
        for (let j = 0; j < 4; j++)
            outputs.push({ address: addresses[i], value: 1000 });
    }
    // Acceptor gets an additional 4000 and 8000
    outputs.push({ address: addresses[1], value: 4000 });
    outputs.push({ address: addresses[1], value: 8000 });
    // Oracle gets 1500 and 4200
    outputs.push({ address: addresses[3], value: 1500 });
    outputs.push({ address: addresses[3], value: 4200 });

    const needed = outputs.reduce((sum, output) => sum + output.value, 0)
        + getByteCount(utxos.length + 1, outputs.length + 1);

    if (total - needed < 546) {
        throw new Error('You do not have enough total balance to do redistribution. You need at least '
            + (needed + 546) + ' satoshis (' + (needed + 546) / 100 + ' XEC) in address ' + collectAddress);
    }

    // Change
    outputs.push({ address: collectAddress, value: total - needed });

    const tx = buildTx(utxos.map(utxo => ({ ...utxo, key: collectKey })), outputs);
    console.log('Redistribute txid:', await broadcast(tx));
};
