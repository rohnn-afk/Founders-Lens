/** Bound staging connection acquisition independently of query execution. */
function stagingConnectionTimeout(env: NodeJS.ProcessEnv): number {
  const value = env['FL_STAGING_DB_CONNECT_TIMEOUT_MS'];
  if (value === undefined) return 4000;
  const timeout = Number(value);
  if (value.length !== 4 || !/^[0-9]{4}$/.test(value) || timeout < 1500 || timeout > 5000) {
    throw new Error('Invalid staging database connection timeout');
  }
  return timeout;
}

/** Validate staging settings before opening a listener or a database pool. */
export function stagingConfig(env: NodeJS.ProcessEnv) {
  const required = (name: string) => {
    const value = env[name];
    if (!value?.trim()) throw new Error('Missing staging setting: ' + name);
    return value;
  };
  if (env['NODE_ENV'] !== 'production' || env['FL_DEPLOYMENT'] !== 'staging' ||
    env['NODE_TLS_REJECT_UNAUTHORIZED'] === '0' ||
    (env['RAILWAY_ENVIRONMENT_NAME'] !== undefined && env['RAILWAY_ENVIRONMENT_NAME'] !== 'staging') ||
    Object.keys(env).some(name => /^(?:FL_P[6789]_|P9_|GROQ_API_KEY$)/.test(name) && env[name])) {
    throw new Error('Staging API configuration conflicts with local or worker configuration');
  }
  const portText = required('PORT');
  const port = Number(portText);
  if (!/^\d+$/.test(portText) || port < 1 || port > 65535) throw new Error('Invalid staging port');
  const origin = required('FL_WEB_ORIGIN');
  const render = env['RENDER'] === 'true';
  const primaryProvider = env['FL_STAGING_PRIMARY_PROVIDER'];
  const neon = primaryProvider === 'neon';
  if (primaryProvider !== undefined && (!neon || !render)) {
    throw new Error('Invalid staging primary provider');
  }
  function parse(name: string) {
    try { return new URL(required(name)); }
    catch { throw new Error('Invalid staging URL: ' + name); }
  }
  if (parse('FL_WEB_ORIGIN').origin !== origin || !origin.startsWith('https://')) {
    throw new Error('Invalid staging web origin');
  }
  function database(name: string, role: string, externalAuthority = false) {
    const url = parse(name);
    const hostAllowed = render
      ? externalAuthority
        ? /^(?:[a-z0-9-]+\.)+[a-z][a-z0-9-]*$/.test(url.hostname) &&
          !/\.(?:localhost|local|internal)$/.test(url.hostname)
        : neon
          ? /^ep-[a-z0-9-]+(?:\.c-[0-9]+)?\.us-west-2\.aws\.neon\.tech$/.test(url.hostname) &&
            !url.hostname.split('.')[0]?.endsWith('-pooler') && (!url.port || url.port === '5432')
          : /^dpg-[a-z0-9-]+$/.test(url.hostname)
      : /^[a-z0-9-]+\.railway\.internal$/.test(url.hostname);
    const queryAllowed = render && (externalAuthority || neon) ? url.search === '?sslmode=verify-full' : !url.search;
    if (url.protocol !== 'postgresql:' || url.username !== role || !url.password ||
      !hostAllowed || !/^\/[a-zA-Z0-9_]+$/.test(url.pathname) || !queryAllowed || url.hash) {
      throw new Error('Invalid staging database credential: ' + name);
    }
    return url;
  }
  const workspace = database('FL_WORKSPACE_DATABASE_URL', 'fl_p6_workspace');
  const conversations = database('FL_CONVERSATIONS_DATABASE_URL', 'fl_p8_conversations');
  const authority = database('FL_AUTHORITY_DATABASE_URL', 'ledger_reader', true);
  const address = (url: URL) => url.hostname + ':' + (url.port || '5432') + url.pathname;
  const directHost = (url: URL) => {
    const host = url.hostname.replace(/-pooler(?=\.)/, '');
    // Treat both Oregon Neon DNS forms as the same endpoint for separation checks.
    return neon ? host.replace(/^(ep-[a-z0-9-]+)\.c-[0-9]+(?=\.us-west-2\.aws\.neon\.tech$)/, '$1') : host;
  };
  const writeSettings = ['FL_STAGING_IDEA_CREATE_DATABASE_URL', 'FL_STAGING_IDEA_EDIT_DATABASE_URL',
    'FL_STAGING_CONVERSATION_WRITE_DATABASE_URL'] as const;
  const writes = env['FL_STAGING_ADMISSION'] === 'standing-founder-write'
    ? {
      ideaCreate: database(writeSettings[0], 'fl_p7_idea_create'),
      ideaEdit: database(writeSettings[1], 'fl_idea_edit'),
      conversation: database(writeSettings[2], 'fl_staging_conversation_write')
    }
    : undefined;
  if (writes ? Object.values(writes).some(url => address(url) !== address(workspace))
    : writeSettings.some(name => name in env)) throw new Error('Invalid staging write profile configuration');
  if (workspace.pathname !== '/founders_lens_staging' || address(workspace) !== address(conversations) ||
    directHost(workspace) === directHost(authority)) {
    throw new Error('Staging databases must use separate primary and authority services');
  }
  return { port, origin, workspace, conversations, authority, writes, required,
    connectionTimeoutMillis: stagingConnectionTimeout(env), bindHost: render ? '0.0.0.0' : '::' };
}
