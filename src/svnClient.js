'use strict';

const vscode = require('vscode');
const { spawn } = require('child_process');
const parsers = require('./parsers');
const cert = require('./cert');
const { buildOpenSslConfig, ensureConfigFile } = require('./tls');
const { redactArgs, isUrl } = require('./util');
const { urlOriginKey, isTlsHandshakeError, isAuthError } = require('./detect');

class SvnError extends Error {
    constructor(message, info) {
        super(message);
        this.name = 'SvnError';
        if (info) Object.assign(this, info);
    }
}

class SvnClient {
    constructor(context, logger, options) {
        const opts = options || {};
        this.context = context;
        this.logger = logger;
        this.rootUri = opts.rootUri;
        this.cwd = opts.rootUri ? opts.rootUri.fsPath : (opts.cwd || process.cwd());
        this.trustStore = new cert.TrustStore(context);
        this._info = undefined;
        this._infoAt = 0;
        this._legacyOrigins = new Set();
        this._fallbackNotified = new Set();
        this._disposed = false;
    }

    get configuration() {
        return vscode.workspace.getConfiguration('svnc');
    }

    svnPath() {
        const value = this.configuration.get('svnPath', 'svn');
        return String(value || 'svn').trim() || 'svn';
    }

    tlsMode() {
        return String(this.configuration.get('tls.mode', 'auto'));
    }

    baseEnv() {
        const env = { ...process.env };
        if (process.platform === 'darwin') {
            env.LC_ALL = 'en_US.UTF-8';
        } else if (process.platform !== 'win32') {
            env.LC_ALL = 'C.UTF-8';
        }
        if (env.LC_ALL) env.LANG = env.LC_ALL;
        return env;
    }

    async legacyConfigFile() {
        const config = this.configuration;
        const content = buildOpenSslConfig({
            minProtocol: config.get('tls.minProtocol', 'TLSv1'),
            maxProtocol: config.get('tls.maxProtocol', ''),
            securityLevel: config.get('tls.securityLevel', 0),
            legacyProvider: config.get('tls.legacyProvider', true) !== false
        });
        return ensureConfigFile(this.context.globalStorageUri.fsPath, content, 'openssl-svnc.cnf');
    }

    async envFor(useLegacy) {
        const env = this.baseEnv();
        const mode = this.tlsMode();
        if (mode === 'custom') {
            const custom = String(this.configuration.get('tls.customConfigPath', '') || '').trim();
            if (!custom) {
                throw new SvnError('TLS mode is "custom" but svnc.tls.customConfigPath is empty.');
            }
            env.OPENSSL_CONF = custom;
        } else if (useLegacy || mode === 'legacy') {
            env.OPENSSL_CONF = await this.legacyConfigFile();
        }
        return env;
    }

    async legacyEnvForDetails() {
        return this.envFor(true);
    }

    dispose() {
        this._disposed = true;
    }

    secretKey(authKey) {
        return `svnc.cred.${authKey}`;
    }

    async getCredentials(authKey) {
        try {
            const raw = await this.context.secrets.get(this.secretKey(authKey));
            if (!raw) return undefined;
            const parsed = JSON.parse(raw);
            if (!parsed || typeof parsed.username !== 'string') return undefined;
            return parsed;
        } catch {
            return undefined;
        }
    }

    async saveCredentials(authKey, credentials) {
        await this.context.secrets.store(this.secretKey(authKey), JSON.stringify(credentials));
    }

    async promptCredentials(authKey, previous) {
        const username = await vscode.window.showInputBox({
            prompt: `SVN username (${authKey})`,
            value: previous && previous.username ? previous.username : '',
            ignoreFocusOut: true
        });
        if (username === undefined) return undefined;
        const password = await vscode.window.showInputBox({
            prompt: `SVN password for ${username}@${authKey}`,
            password: true,
            value: '',
            ignoreFocusOut: true
        });
        if (password === undefined) return undefined;
        const credentials = { username, password };
        await this.saveCredentials(authKey, credentials);
        return credentials;
    }

    async resolveOrigin() {
        if (this.rootUri) {
            try {
                const info = await this.getInfo();
                return info.url ? urlOriginKey(info.url) : undefined;
            } catch {
                return undefined;
            }
        }
        return undefined;
    }

    buildGlobalArgs(state, origin) {
        const args = ['--non-interactive', '--no-auth-cache'];
        const flags = [...new Set([
            ...(origin ? this.trustStore.get(origin) : []),
            ...(state.extraTrust || [])
        ])];
        if (flags.length) args.push(`--trust-server-cert-failures=${flags.join(',')}`);
        if (state.credentials && typeof state.credentials.username === 'string' && state.credentials.username !== '') {
            args.push('--username', state.credentials.username);
        }
        let stdin = '';
        if (state.credentials && typeof state.credentials.password === 'string') {
            if (state.usePasswordArg) {
                args.push('--password', state.credentials.password);
            } else {
                args.push('--password-from-stdin');
                stdin = state.credentials.password + '\n';
            }
        }
        return { args, stdin };
    }

    async run(args, options) {
        const opts = options || {};
        const silent = opts.silent === true;
        const origin = opts.url ? urlOriginKey(opts.url) : await this.resolveOrigin();
        const authKey = origin || `local:${this.cwd}`;
        const mode = this.tlsMode();
        const state = {
            useLegacy: mode === 'legacy' || (mode === 'auto' && !!origin && this._legacyOrigins.has(origin)),
            usePasswordArg: false,
            extraTrust: [],
            credentials: undefined,
            tlsRetried: false,
            certRetried: false,
            authRetries: 0
        };
        state.credentials = await this.getCredentials(authKey);

        const maxAttempts = 6;
        for (let attempt = 0; attempt < maxAttempts; attempt++) {
            const built = this.buildGlobalArgs(state, origin);
            const fullArgs = [...built.args, ...args];
            const env = await this.envFor(state.useLegacy);
            try {
                const stdout = await this.spawnSvn(fullArgs, {
                    cwd: opts.cwd || this.cwd,
                    env,
                    stdin: built.stdin,
                    token: opts.token,
                    timeout: opts.timeout || 120000,
                    legacy: state.useLegacy
                });
                if (state.useLegacy && origin && mode === 'auto' && state.tlsRetried) {
                    this._legacyOrigins.add(origin);
                }
                return stdout;
            } catch (error) {
                if (!(error instanceof SvnError)) throw error;
                if (error.code === 'ENOENT') {
                    throw new SvnError(
                        `svn executable not found: ${this.svnPath()}. Set the correct path in svnc.svnPath.`,
                        { cause: error }
                    );
                }
                if (opts.allowRecovery === false) throw error;
                const stderr = error.stderr || '';

                // svn < 1.10 does not know --password-from-stdin.
                if (!state.usePasswordArg
                    && state.credentials
                    && typeof state.credentials.password === 'string'
                    && /password-from-stdin/i.test(stderr)
                    && /unrecognized option|invalid option|unknown option/i.test(stderr)) {
                    state.usePasswordArg = true;
                    continue;
                }

                // TLS protocol floor: retry once with the compatibility config.
                if (!state.tlsRetried && mode === 'auto' && isTlsHandshakeError(stderr)) {
                    state.tlsRetried = true;
                    state.useLegacy = true;
                    this.notifyLegacyFallback(origin);
                    continue;
                }

                // Certificate trust (never automatic).
                const certFailure = cert.parseCertificateFailure(stderr);
                if (certFailure && !state.certRetried) {
                    if (!origin) {
                        throw new SvnError(
                            `Server certificate verification failed, but the server origin could not be determined, so trust cannot be recorded: ${certFailure.detail}`,
                            { cause: error, stderr: error.stderr, stdout: error.stdout }
                        );
                    }
                    if (silent) throw error;
                    state.certRetried = true;
                    const decision = await cert.promptTrust(
                        origin,
                        certFailure.detail,
                        certFailure.failures,
                        async () => cert.fetchCertificateDetails(
                            opts.url || (this._info && this._info.url) || '',
                            await this.legacyEnvForDetails(),
                            this.logger
                        )
                    );
                    if (!decision) throw error;
                    if (decision.permanent) {
                        await this.trustStore.add(origin, decision.failures, true);
                    } else {
                        state.extraTrust.push(...decision.failures);
                    }
                    continue;
                }

                // Credentials.
                if (!silent && isAuthError(stderr) && state.authRetries < 2) {
                    state.authRetries += 1;
                    const credentials = await this.promptCredentials(authKey, state.credentials);
                    if (credentials) {
                        state.credentials = credentials;
                        state.usePasswordArg = false;
                        continue;
                    }
                }

                throw error;
            }
        }
        throw new SvnError('SVN command failed: too many retries.');
    }

    notifyLegacyFallback(origin) {
        const key = origin || '<local>';
        if (this._fallbackNotified.has(key)) return;
        this._fallbackNotified.add(key);
        this.logger.warn(`TLS handshake failed; switched to compatibility mode (${key})`);
        vscode.window.setStatusBarMessage('SVN: the server only supports legacy TLS; compatibility mode enabled', 6000);
    }

    spawnSvn(args, options) {
        const opts = options || {};
        const cwd = opts.cwd || this.cwd;
        return new Promise((resolve, reject) => {
            let child;
            try {
                child = spawn(this.svnPath(), args, {
                    cwd,
                    env: opts.env,
                    windowsHide: true,
                    stdio: ['pipe', 'pipe', 'pipe']
                });
            } catch (error) {
                reject(new SvnError(`Could not start ${this.svnPath()}: ${error.message}`, { cause: error }));
                return;
            }

            // Writing to a stdin whose child already exited emits EPIPE; without
            // a listener that would surface as an unhandled stream error.
            try { child.stdin.on('error', () => {}); } catch { /* ignore */ }

            let stdout = '';
            let stderr = '';
            let done = false;
            let timer = null;
            let cancellation = null;

            const finish = (error) => {
                if (done) return;
                done = true;
                if (timer) clearTimeout(timer);
                if (cancellation) cancellation.dispose();
                if (error) reject(error); else resolve(stdout);
            };

            child.stdout.on('data', (chunk) => { stdout += chunk.toString(); });
            child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
            child.on('error', (error) => {
                const wrapped = new SvnError(`Could not run ${this.svnPath()}: ${error.message}`, {
                    code: error.code,
                    stderr
                });
                finish(wrapped);
            });
            child.on('close', (code) => {
                if (code === 0) {
                    if (this.configuration.get('verbose', false) && stdout.trim()) {
                        this.logger.info(stdout.trim());
                    }
                    finish();
                    return;
                }
                const firstError = stderr.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).pop();
                const message = firstError || `${this.svnPath()} exited with code ${code}`;
                finish(new SvnError(message, {
                    code,
                    stdout,
                    stderr,
                    args: redactArgs(args)
                }));
            });

            const timeout = opts.timeout || 120000;
            timer = setTimeout(() => {
                try { child.kill('SIGTERM'); } catch { /* ignore */ }
                finish(new SvnError(`svn command timed out after ${Math.round(timeout / 1000)} seconds`, {
                    code: 'ETIMEDOUT',
                    stdout,
                    stderr
                }));
            }, timeout);

            if (opts.token) {
                cancellation = opts.token.onCancellationRequested(() => {
                    try { child.kill('SIGTERM'); } catch { /* ignore */ }
                    finish(new SvnError('SVN operation canceled.', { code: 'ECANCELED', stdout, stderr }));
                });
            }

            this.logger.info(`svn ${redactArgs(args).join(' ')}  [cwd=${cwd}${opts.legacy ? ', legacy-tls' : ''}]`);
            try {
                if (typeof opts.stdin === 'string' && opts.stdin.length) child.stdin.write(opts.stdin);
                child.stdin.end();
            } catch {
                // The process may already have exited.
            }
        });
    }

    async getInfo(force) {
        if (!force && this._info && Date.now() - this._infoAt < 30000) return this._info;
        const stdout = await this.spawnSvn(
            ['--non-interactive', '--no-auth-cache', 'info', '--xml', this.cwd],
            { cwd: this.cwd, env: this.baseEnv(), timeout: 30000 }
        );
        const info = parsers.parseInfoXml(stdout);
        this._info = info;
        this._infoAt = Date.now();
        return info;
    }

    async getStatus(options) {
        const opts = options || {};
        const args = ['status', '--xml', '--no-ignore'];
        const remote = opts.remote === undefined
            ? this.configuration.get('remoteStatus', false)
            : opts.remote === true;
        if (remote) args.push('-u');
        args.push(opts.path || this.cwd);
        const stdout = await this.run(args, {
            cwd: opts.cwd || this.cwd,
            silent: opts.silent !== false,
            timeout: 180000
        });
        return parsers.parseStatusXml(stdout, opts.root || this.cwd);
    }

    async log(target, limit, options) {
        const opts = options || {};
        const count = Math.max(1, Number(limit) || 100);
        const args = ['log', '--xml', '-v', '-l', String(count)];
        if (opts.startRevision !== undefined && opts.startRevision !== null && opts.startRevision !== '') {
            args.push('-r', `${opts.startRevision}:1`);
        }
        args.push(target);
        const stdout = await this.run(args, {
            cwd: this.cwd,
            url: isUrl(target) ? target : undefined,
            timeout: 180000
        });
        return parsers.parseLogXml(stdout);
    }

    async list(url) {
        const stdout = await this.run(['list', '--xml', url], {
            cwd: this.cwd,
            url,
            timeout: 60000
        });
        return parsers.parseListXml(stdout);
    }

    async urlInfo(url) {
        const stdout = await this.run(['info', '--xml', url], {
            cwd: this.cwd,
            url,
            timeout: 60000
        });
        return parsers.parseInfoXml(stdout);
    }

    async cat(target, revision, options) {
        const opts = options || {};
        return this.run(
            ['cat', '-r', String(revision || 'BASE'), target],
            {
                cwd: opts.cwd || this.cwd,
                url: isUrl(target) ? target : undefined,
                silent: opts.silent !== false,
                timeout: opts.timeout || 90000,
                allowRecovery: opts.allowRecovery
            }
        );
    }

    async blame(target, options) {
        const opts = options || {};
        const stdout = await this.run(['blame', '--xml', '-v', target], {
            cwd: opts.cwd || this.cwd,
            url: isUrl(target) ? target : undefined,
            silent: opts.silent === true,
            token: opts.token,
            timeout: 120000
        });
        return parsers.parseBlameXml(stdout);
    }

    async properties(target) {
        const stdout = await this.run(['proplist', '--xml', '-v', target], {
            cwd: this.cwd,
            url: isUrl(target) ? target : undefined,
            timeout: 60000
        });
        return parsers.parseProplistXml(stdout);
    }
}

module.exports = {
    SvnClient,
    SvnError
};
