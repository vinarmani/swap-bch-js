// The part of Node's url module used by bcash's HTTP client
exports.parse = function parse(str) {
    const { protocol, hostname, port, pathname, search, hash, username, password } = new URL(str);
    const auth = username ? decodeURIComponent(username) + ':' + decodeURIComponent(password) : null;
    return { protocol, hostname, port, pathname, search, hash, auth };
};
