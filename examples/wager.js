// The steps which the escrow and threshold examples have in common
const MTX = require('bcash/lib/primitives/mtx');
const Address = require('bcash/lib/primitives/address');
const Script = require('bcash/lib/script/script');
const hash160 = require('bcrypto/lib/hash160');
const {
    Swp, Bfp, swp, bfp, network, utils, getConfig, getKey, getAddress, getTotal, getByteCount,
    getXecUtxos, getOutput, buildTx, countersign, broadcast, getSender, encrypt
} = require('./common');
const contracts = require('./contracts');
const collect = require('./e2e_collect.js');

const compilerId = 'jeton';

// Uploads an object as a JSON file. Returns its bitcoinfile: URI.
async function uploadJson(utxo, wif, name, object) {
    const file = Buffer.from(JSON.stringify(object));
    const cost = Bfp.calculateFileUploadCost(file.length, {
        msgType: 1,
        chunkCount: 0,
        fileName: name,
        fileExt: '.json',
        fileSize: file.length,
        fileSha256Hex: '00'.repeat(32) // not needed for cost estimate stage
    });
    console.log(name + ' upload cost: ', cost);
    if (utxo.satoshis < cost)
        throw new Error('You need a UTXO of at least ' + cost + ' satoshis to upload ' + name);
    return bfp.uploadFile(utxo, getAddress(getKey(wif)), wif, file, name, '.json');
}

async function downloadJson(uri) {
    const { passesHashCheck, fileBuf } = await bfp.downloadFile(uri);
    if (!passesHashCheck)
        throw new Error("Downloaded file's sha256 does not match its metadata");
    return JSON.parse(fileBuf.toString('utf-8'));
}

// An oracle publishes its result in a file funded by output 1 (the baton) of its
// signal. Follows that chain of transactions, returning null if there is no result.
async function getOracleResult(oracleBfp) {
    let txid = oracleBfp.replace('bitcoinfile:', '');
    for (;;) {
        const { spentBy } = await getOutput(txid, 1);
        if (!spentBy)
            return null;
        txid = spentBy.txid;
        const { script } = (await network.getTransaction(txid)).outputs[0];
        if (bfp.parsebfpDataOpReturn(script).type === 'metadata')
            return downloadJson('bitcoinfile:' + txid);
    }
}

// version: name of the contract in contracts.js
// oracle: { name, data } of the oracle's signal
// partyIndex: side taken by the offering party
// fillTerms(terms): returns the oracle's terms with values chosen by the offering party
// buildScript(oracleContract, terms, pubKeyHashes): the contract, for the public key hash of each party
// check(parsed, oracleContract, terms, pubKeyHash): throws if a contract is not as offered
// getWinningMessage({ oracleBfp, oracleWif }): returns { message, signature, locktime }
module.exports = async function wager(options) {
    const { version, oracle, partyIndex, fillTerms, buildScript, getWinningMessage } = options;

    // First run the collection and redistribution script
    await collect();

// 1. Set keys for the oracle, offering party and accepting party

    const { wifArray } = getConfig();
    const [offerWif, acceptWif, , oracleWif] = wifArray;
    const offerKey = getKey(offerWif);
    const acceptKey = getKey(acceptWif);
    const offerAddr = getAddress(offerKey);
    const acceptAddr = getAddress(acceptKey);

// 2. Oracle broadcasts signal

    const oracleUtxos = await getXecUtxos(getAddress(getKey(oracleWif)));
    oracleUtxos.sort((a, b) => b.satoshis - a.satoshis);
    const oracleFileId = await uploadJson(oracleUtxos[0], oracleWif, oracle.name, oracle.data);
    console.log('Oracle signal Id: ', oracleFileId);

// 3. Offering party looks for oracle, constructs offer and broadcasts

    const offeredContract = (await downloadJson(oracleFileId)).contracts[compilerId][version];

    // Sort UTXOs and pick smallest to use as wager in signal
    const offerUtxos = await getXecUtxos(offerAddr);
    offerUtxos.sort((a, b) => b.satoshis - a.satoshis);
    const wagerUtxo = offerUtxos.pop();

    const msgType = 2; // escrow
    const config = {
        msgClass: 1,
        msgType,
        oracleBfp: oracleFileId,
        compilerId,
        compilerVersion: version,
        contractPartyIndex: partyIndex,
        pubKey: offerKey.getPublicKey('hex'),
        exactUtxoTxId: wagerUtxo.txid,
        exactUtxoIndex: wagerUtxo.vout,
        terms: utils.termsArrayToBuffer(fillTerms(offeredContract.terms)).toString('hex'),
        appendedScriptPubKey: '76a91410c1db6f3076e020974ef540199e7ae4b76fbafa88ac',
        appendedSats: 1000
    };
    const signalCost = Swp.calculateFileUploadCost(0, config);
    console.log('Cost to Upload Signal: ', signalCost);
    if (signalCost > getTotal(offerUtxos))
        throw new Error('Insufficient funds to send offer signal. Needed: ' + signalCost + '. You have: ' + getTotal(offerUtxos));

    const offerSignalId = await swp.uploadSignal(msgType, offerUtxos, offerAddr, offerWif, config);
    console.log('Offer Signal ID: ', offerSignalId);

// 4. Accepting party looks for offer

    const signal = await swp.bitdb.getSignalMetadata(2, offerSignalId);
    console.log('Offer signal found. Metadata: ', signal);

// 5. Accepting party crafts escrow payment

    const offered = await getOutput(signal.exactUtxoTxId, signal.exactUtxoIndex);
    if (offered.spentBy)
        throw new Error('Offered UTXO has already been spent');

    // Use Signal and Oracle data to build the contract
    const acceptContract = (await downloadJson(signal.oracleBfp)).contracts[compilerId][version];
    const acceptTerms = utils.termsBufferToArray(Buffer.from(signal.terms, 'hex'), acceptContract.terms);
    const pubKeyHashes = [acceptKey.getKeyHash('hex'), acceptKey.getKeyHash('hex')];
    pubKeyHashes[signal.contractPartyIndex] = hash160.digest(Buffer.from(signal.pubKey, 'hex')).toString('hex');
    const contract = buildScript(acceptContract, acceptTerms, pubKeyHashes);
    console.log('Contract successfully created. Will be at address:', contracts.toAddress(contract));

    // Both parties put in the same amount, and the accepting party pays the fees
    const escrowAmount = offered.satoshis * 2;
    const feeAmount = signal.appendedScriptPubKey && signal.appendedSats >= 546 ? signal.appendedSats : 0;
    const outputs = [{ script: contracts.toP2sh(contract).toRaw(), value: escrowAmount }];
    if (feeAmount)
        outputs.push({ script: Buffer.from(signal.appendedScriptPubKey, 'hex'), value: feeAmount });

    // Pull UTXOs needed for tx starting with the largest
    const acceptUtxos = await getXecUtxos(acceptAddr);
    acceptUtxos.sort((a, b) => a.satoshis - b.satoshis);
    const paymentUtxos = [];
    const getChange = () => getTotal(paymentUtxos) + offered.satoshis - escrowAmount - feeAmount
        - getByteCount(paymentUtxos.length + 1, outputs.length + 1);
    while (getChange() < 546) {
        if (acceptUtxos.length === 0)
            throw new Error('You ran out of available UTXOs: ' + acceptAddr + ' to add more');
        paymentUtxos.push(acceptUtxos.pop());
    }
    outputs.push({ address: acceptAddr, value: getChange() });

    // The wager (input #0) is left for the offering party to sign
    const halfSigned = buildTx([offered, ...paymentUtxos.map(utxo => ({ ...utxo, key: acceptKey }))], outputs);

    // The payment is the length of the contract, the contract and the transaction
    const contractLength = Buffer.alloc(4);
    contractLength.writeUInt32LE(contract.toRaw().length);
    const encrypted = await encrypt(await getSender(signal.URI),
        Buffer.concat([contractLength, contract.toRaw(), halfSigned.toRaw()]));

    const paymentConfig = {
        msgClass: 2,
        msgType,
        signalSha256Hex: signal.URI.replace('swap:', ''),
        p2shScriptPubKey: contracts.toP2sh(contract).toRaw(),
        chunkData: null // chunk not needed for cost estimate stage
    };
    const paymentCost = Swp.calculateFileUploadCost(encrypted.length, paymentConfig);
    console.log('Payment upload cost: ', paymentCost);
    if (getTotal(acceptUtxos) < paymentCost)
        throw new Error('Insufficient funds in ' + acceptAddr + ' to send escrow payment. Needed: ' + paymentCost + '. You have: ' + getTotal(acceptUtxos));

    const paymentFileId = await swp.uploadPayment(acceptUtxos, acceptAddr, acceptWif, encrypted,
        paymentConfig.signalSha256Hex, offerAddr, paymentConfig.p2shScriptPubKey);
    console.log('Payment file ID: ', paymentFileId);

// 6. Offering party looks for payment, downloads and validates it

    const [payment] = await swp.bitdb.getPaymentMetadata(2, null, offerSignalId);
    console.log('Escrow payment metadata:', payment);

    const { fileBuf } = await swp.downloadTx(payment.URI, offerWif);
    const end = 4 + fileBuf.readUInt32LE();
    const receivedContract = contracts.fromRaw(fileBuf.slice(4, end));
    const paymentTx = MTX.fromRaw(fileBuf.slice(end));

    const { prevout } = paymentTx.inputs[0];
    if (prevout.txid() !== wagerUtxo.txid || prevout.index !== wagerUtxo.vout)
        throw new Error('Payment does not spend the offered UTXO');

    const myTerms = utils.termsBufferToArray(Buffer.from(config.terms, 'hex'), offeredContract.terms);
    const parsed = contracts[version].parse(receivedContract);
    console.log('Parsed contract:', parsed);
    options.check(parsed, offeredContract, myTerms, offerKey.getKeyHash('hex'));

    // Parsing reads only some of the contract: the rest must be the same too
    const rebuilt = contracts[version].build(parsed);
    if (!rebuilt.toRaw().equals(receivedContract.toRaw()))
        throw new Error('Not the script of the contract which was offered');

    const contractOutput = paymentTx.outputs.find(output => output.script.equals(contracts.toP2sh(receivedContract)));
    if (!contractOutput || contractOutput.value !== wagerUtxo.satoshis * 2)
        throw new Error('Incorrect amount in escrow contract');

    if (paymentTx.inputs.slice(1).some(input => input.script.raw.length === 0))
        throw new Error('Missing signatures on inputs from accepting party');

// 7. If all checks pass, offering party countersigns input 0 and broadcasts

    countersign(paymentTx, 0, wagerUtxo, offerKey);
    console.log('Completed contract broadcast', await broadcast(paymentTx));

// 8. Winner (the accepting party, in these examples) collects funds once there is a result

    const { message, signature, locktime } = await getWinningMessage({ oracleBfp: signal.oracleBfp, oracleWif });

    const contractAddress = Address.fromScript(Script.fromRaw(payment.p2shScriptPubKey, 'hex')).toString('main');
    const winnings = await getXecUtxos(contractAddress);
    if (winnings.length === 0)
        throw new Error('There are no available winning UTXOs to collect');

    // Each input also has the contract, the message and its signature
    const fee = getByteCount(winnings.length, 1) + (contract.toRaw().length + 110) * winnings.length;
    const collectTx = buildTx(winnings, [{ address: acceptAddr, value: getTotal(winnings) - fee }]);
    if (locktime)
        collectTx.setLocktime(locktime);
    winnings.forEach((utxo, i) => contracts.spend(collectTx, i, contract, utxo.satoshis, acceptKey, message, signature));
    console.log('Winnings collected!', await broadcast(collectTx));
};

Object.assign(module.exports, { uploadJson, downloadJson, getOracleResult });
