const MTX = require('bcash/lib/primitives/mtx');
const {
    Swp, swp, network, getConfig, getKey, getAddress, getTotal, getByteCount,
    getXecUtxos, getOutput, buildTx, countersign, broadcast, getSender, encrypt, run
} = require('./common');
const collect = require('./e2e_collect.js');

// OP_RETURN of an SLP SEND transaction. SLP requires every field to be pushed
// with its length, even those for which the script has a shorter opcode.
function buildSlpSend(tokenId, amounts) {
    const fields = [
        Buffer.from('SLP\0'), Buffer.from([1]), Buffer.from('SEND'), Buffer.from(tokenId, 'hex'),
        ...amounts.map(amount => Buffer.from(BigInt(amount).toString(16).padStart(16, '0'), 'hex'))
    ];
    return Buffer.concat([Buffer.from([0x6a]), ...fields.flatMap(field => [Buffer.from([field.length]), field])]);
}

run(async function () {
    // First run the collection and redistribution script
    await collect();

// 1. Set keys for the offering party and purchasing party

    const { wifArray } = getConfig();
    const [offerWif, acceptWif] = wifArray; // Offering the SLP tokens
    const offerKey = getKey(offerWif);
    const acceptKey = getKey(acceptWif);
    const offerAddr = getAddress(offerKey);
    const acceptAddr = getAddress(acceptKey);

    const offerUtxos = await getXecUtxos(offerAddr);
    let acceptUtxos = await getXecUtxos(acceptAddr);
    console.log('UTXOs found. Creating Offer Signal...');

// 2. Offering party broadcasts SELL signal for a token UTXO

    // Choose the SLP token you want to exchange for XEC, or leave empty for any in the address
    const tokenId = process.env.TOKEN_ID;

    const tokenUtxo = (await network.getUtxos(offerAddr))
        .find(({ slp }) => slp && Number(slp.value) > 0 && (!tokenId || slp.tokenId === tokenId));
    if (!tokenUtxo)
        throw new Error('You must have some SLP tokens (preferably a single UTXO of 10 tokens) in the offerer address, ' + offerAddr);

    const msgType = 1; // exchange
    const config = {
        tokenId: tokenUtxo.slp.tokenId,
        buyOrSell: 'SELL', // SELLing the token at tokenId, which means offering SLP tokens for sale in exchange for XEC
        rate: 600, // Number of satoshis to buy one unit of SLP token
        reserve: false,
        exactUtxoTxId: tokenUtxo.txid,
        exactUtxoIndex: tokenUtxo.vout,
        minSatsToExchange: 0
    };
    const uploadCost = Swp.calculateFileUploadCost(0, { msgClass: 1, msgType, ...config });
    console.log('Cost to Upload Signal: ', uploadCost);
    if (uploadCost > getTotal(offerUtxos))
        throw new Error('Insufficient funds to send offer signal. Needed: ' + uploadCost + '. You have: ' + getTotal(offerUtxos));

    const offerSignalId = await swp.uploadSignal(msgType, offerUtxos, offerAddr, offerWif, config);
    console.log('Offer Signal Id: ', offerSignalId);

// 3. Purchasing party looks for the signal

    const offerMetadata = await swp.bitdb.getSignalMetadata(1, offerSignalId);
    console.log('Offer signal found. Metadata: ', offerMetadata);

// 4. Purchasing party constructs payment tx and broadcasts

    // Find info about the offered UTXO and figure out the required output
    const offered = await getOutput(offerMetadata.exactUtxoTxId, offerMetadata.exactUtxoIndex);
    const { slp } = (await network.getUtxos(offerAddr))
        .find(utxo => utxo.txid === offered.txid && utxo.vout === offered.vout) || {};
    if (!slp || slp.tokenId !== offerMetadata.tokenId)
        throw new Error('UTXO referenced in offer is spent, or not of the tokenId referenced in offer');

    const { decimals, ticker } = await network.client.get('/token/' + slp.tokenId);
    const tokenQty = Number(slp.value) / 10 ** decimals;
    const satsRequiredToBuy = Math.ceil(tokenQty * offerMetadata.rate);
    console.log('Will be exchanging ' + satsRequiredToBuy + ' satoshis for ' + tokenQty + ' ' + ticker);

    const opReturn = buildSlpSend(slp.tokenId, [slp.value]);

    // Pull UTXOs needed for tx starting with the smallest
    acceptUtxos.sort((a, b) => b.satoshis - a.satoshis);
    const paymentUtxos = [];
    const getSatsNeeded = () => satsRequiredToBuy + getByteCount(1 + paymentUtxos.length, 3) + opReturn.length + 32; // add padding
    while (getTotal(paymentUtxos) < getSatsNeeded()) {
        if (acceptUtxos.length === 0)
            throw new Error('You must have at least ' + getSatsNeeded() + ' satoshis in address: ' + acceptAddr + ' to create payment transaction');
        paymentUtxos.push(acceptUtxos.pop());
    }

    const outputs = [
        { script: opReturn, value: 0 },
        { address: acceptAddr, value: 546 }, // the tokens
        { script: Buffer.from(offered.script, 'hex'), value: satsRequiredToBuy } // XEC to the offering party
    ];
    const change = getTotal(paymentUtxos) + offered.satoshis - 546 - getSatsNeeded();
    if (change >= 546)
        outputs.push({ address: acceptAddr, value: change });

    // The token input (index #0) is left for the offering party to sign
    const tx = buildTx([offered, ...paymentUtxos.map(utxo => ({ ...utxo, key: acceptKey }))], outputs);
    console.log('Half-signed transaction hex', tx.toRaw().toString('hex'));

    // Encrypt to the public key which signed the offer signal
    const pubKey = await getSender(offerMetadata.URI);
    const encrypted = await encrypt(pubKey, tx.toRaw());

    const paymentConfig = {
        msgClass: 2,
        msgType,
        signalSha256Hex: offerMetadata.URI.replace('swap:', ''),
        chunkData: null // chunk not needed for cost estimate stage
    };
    const paymentUploadCost = Swp.calculateFileUploadCost(encrypted.length, paymentConfig);
    console.log('Encoded payment upload cost: ', paymentUploadCost);
    if (getTotal(acceptUtxos) < paymentUploadCost)
        throw new Error('You must have an additional ' + paymentUploadCost + ' satoshis in address: ' + acceptAddr + ' to upload payment');

    const paymentFileId = await swp.uploadPayment(acceptUtxos, acceptAddr, acceptWif, encrypted,
        paymentConfig.signalSha256Hex, offerAddr);
    console.log('Payment file ID: ', paymentFileId);

// 5. Offering party looks for payment and downloads it once found

    const [paymentMetadata] = await swp.bitdb.getPaymentMetadata(1, null, offerSignalId);
    console.log('Exchange payment metadata:', paymentMetadata);

    const { fileBuf } = await swp.downloadTx(paymentMetadata.URI, offerWif);
    const paymentTx = MTX.fromRaw(fileBuf);

// 6. Offering party validates payment

    const { prevout } = paymentTx.inputs[0];
    if (prevout.txid() !== tokenUtxo.txid || prevout.index !== tokenUtxo.vout)
        throw new Error('Invalid transaction. Does not spend the offered UTXO');

    if ((await getOutput(tokenUtxo.txid, tokenUtxo.vout)).spentBy)
        throw new Error('Offered UTXO has already been spent');

    // Ensure exchange amount is correct and is sent to correct address
    const amountPaid = paymentTx.outputs
        .filter(output => output.script.toRaw().toString('hex') === offered.script)
        .reduce((total, output) => total + output.value, 0);
    if (amountPaid < satsRequiredToBuy)
        throw new Error('Invalid transaction. Insufficient funds paid.');

// 7. If payment is valid, offering party countersigns and broadcasts

    countersign(paymentTx, 0, offered, offerKey);
    console.log('Final completed exchange tx:', await broadcast(paymentTx));
});
