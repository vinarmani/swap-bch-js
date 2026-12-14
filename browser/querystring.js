// The part of Node's querystring module used by bcash's HTTP client
exports.stringify = query => new URLSearchParams(query).toString();
exports.parse = str => Object.fromEntries(new URLSearchParams(str));
