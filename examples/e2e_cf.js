const Script = require('bcash/lib/script/script');
const MTX = require('bcash/lib/primitives/mtx');
const {
    Swp, swp, utils, network, getConfig, getKey, getAddress, getTotal, getByteCount,
    getXecUtxos, getOutput, buildTx, broadcast, encrypt, run
} = require('./common');
const collect = require('./e2e_collect.js');

run(async function () {
    // First run the collection and redistribution script
    await collect();

// 1. Set keys for the offering party and funding parties

    const { wifArray } = getConfig();
    const offerWif = wifArray[0];
    const offerKey = getKey(offerWif);
    const offerAddr = getAddress(offerKey);
    const offerUtxos = await getXecUtxos(offerAddr);

    const funders = [];
    for (const wif of wifArray.slice(1, 4)) {
        const key = getKey(wif);
        const address = getAddress(key);
        const utxos = await getXecUtxos(address);
        // Sort the UTXOs by satoshi value in descending order
        utxos.sort((a, b) => b.satoshis - a.satoshis);
        funders.push({ wif, key, address, utxos });
    }

    console.log('UTXOs found. Creating Offer Signal...');

// 2. Offering Party constructs and broadcasts signal

    const msgType = 3; // crowdfund

    // Pay to 2 outputs at Offering Party's address
    const script = Script.fromPubkeyhash(offerKey.getKeyHash()).toRaw();
    const config = {
        msgClass: 1,
        msgType,
        campaignUri: 'https://swapcrowdfund.com/somecampaign',
        outputs: utils.outputsArrayToBuffer([
            { script, value: 3500 },
            { script, value: 2000 }
        ])
    };

    // estimate upload cost for funding the transaction (no file included in this tx)
    const uploadCost = Swp.calculateFileUploadCost(0, config);
    console.log('Cost to Upload Signal: ', uploadCost);
    if (uploadCost > getTotal(offerUtxos))
        throw new Error('Insufficient funds to send offer signal. Needed: ' + uploadCost + '. You have: ' + getTotal(offerUtxos));

    const offerSignalId = await swp.uploadSignal(msgType, offerUtxos, offerAddr, offerWif, config);
    console.log('Offer Signal Id: ', offerSignalId);

// 3. Funding parties look for signal

    const offerMetadata = await swp.bitdb.getSignalMetadata(3, offerSignalId);
    console.log('Offer signal found. Metadata: ', offerMetadata);

// 4. Each funding party creates and broadcasts a Payment message with their inputs

    // The first funder will contribute two inputs while the second and third will each contribute one input
    funders[0].utxos.reverse();

    for (const [i, funder] of funders.entries()) {
        const contributed = funder.utxos.splice(0, i === 0 ? 2 : 1);
        // Sign with ANYONECANPAY, so that the inputs of the others can be added later
        const tx = buildTx(contributed.map(utxo => ({ ...utxo, key: funder.key })), offerMetadata.outputs,
            Script.hashType.ALL | Script.hashType.ANYONECANPAY);

        // Convert to raw tx inputs format
        const inputs = utils.inputsArrayToBuffer(tx.inputs.map(input => ({
            txid: Buffer.from(input.prevout.txid(), 'hex'),
            vout: input.prevout.index,
            scriptSig: input.script.toRaw(),
            sequence: input.sequence
        })));

        const encrypted = await encrypt(offerKey.getPublicKey(), inputs);

        const paymentConfig = {
            msgClass: 2,
            msgType: 3,
            signalSha256Hex: offerMetadata.URI.replace('swap:', ''),
            chunkData: null // chunk not needed for cost estimate stage
        };
        const paymentCost = Swp.calculateFileUploadCost(encrypted.length, paymentConfig);
        console.log('upload cost: ', paymentCost);
        if (getTotal(funder.utxos) < paymentCost)
            throw new Error('You must have an additional ' + paymentCost + ' satoshis in address: ' + funder.address + ' to upload payment');

        // Sent to the offering party, who finds it at their address
        const paymentFileId = await swp.uploadPayment(funder.utxos, funder.address, funder.wif, encrypted,
            paymentConfig.signalSha256Hex, offerAddr, null, true);
        console.log('Payment file ID for ' + funder.address + ': ', paymentFileId);
    }

// 5. Offering party looks for payments and downloads them once found

    const payments = await swp.bitdb.getPaymentMetadata(3, null, offerMetadata.URI);
    console.log('Crowdfund payment metadata:', payments);

    // Make sure that the inputs are unspent
    // Additional validations can (and should) be made against the signatures to ensure they are valid and use ANYONECANPAY
    const validInputs = [];
    let inputTotal = 0;
    for (const payment of payments) {
        const { fileBuf } = await swp.downloadTx(payment.URI, offerWif);
        console.log('crowdfund tx download complete for ' + payment.URI);

        for (const input of utils.inputsBufferToArray(fileBuf)) {
            // Inputs are in raw format, with the txid bytes reversed
            const output = await getOutput(Buffer.from(input.txid).reverse().toString('hex'), input.vout);
            if (!output.spentBy) {
                validInputs.push(input);
                inputTotal += output.satoshis;
            }
        }
    }

    const outputTotal = offerMetadata.outputs.reduce((total, output) => total + output.value, 0);
    const byteCount = getByteCount(validInputs.length, offerMetadata.outputs.length);
    console.log('inputs:', inputTotal, 'outputs:', outputTotal, 'fee:', byteCount);
    if (inputTotal < outputTotal + byteCount)
        throw new Error('Inputs are insufficient. Crowdfund transaction cannot be created');

// 6. If the inputs are sufficient for creating a valid transaction, create and broadcast it

    const finalTx = new MTX({ version: 2 });
    for (const { script, value } of offerMetadata.outputs)
        finalTx.addOutput(Script.fromRaw(script), value);
    for (const input of validInputs) {
        finalTx.addInput({
            prevout: { hash: input.txid, index: input.vout },
            script: Script.fromRaw(input.scriptSig),
            sequence: input.sequence
        });
    }

    console.log('Final, fully funded tx:', await broadcast(finalTx));
});
