const { MongoClient } = require('mongodb');
require('dotenv').config();

const SETTING_KEY = 'growtopia_login_config';

const DEFAULT_GROWTOPIA_CONFIG = Object.freeze({
  protocol: 226,
  version: '5.57',
  fz: 23455736,
  zf: -1185354892,
  platformId: '0,1,1',
  nameLetters: 'abcdefghijklmnopqrstuvwxyz',
  nameLength: 10
});

function getMongoUri() {
  if (!process.env.MONGO_DB_URI) {
    throw new Error('MONGO_DB_URI is not set');
  }
  return process.env.MONGO_DB_URI;
}

function getSettingsDbName() {
  return process.env.SETTINGS_DB || process.env.DB || 'bypass_db';
}

function normalizeGrowtopiaConfig(raw = {}) {
  const merged = { ...DEFAULT_GROWTOPIA_CONFIG, ...(raw || {}) };
  const protocol = Number.parseInt(merged.protocol, 10);
  const fz = Number.parseInt(merged.fz, 10);
  const zf = Number.parseInt(merged.zf, 10);
  const version = String(merged.version || DEFAULT_GROWTOPIA_CONFIG.version).trim();
  const platformId = String(merged.platformId || DEFAULT_GROWTOPIA_CONFIG.platformId).trim();

  // Custom letters untuk generate GrowID name (opsional)
  let nameLetters = String(merged.nameLetters == null ? DEFAULT_GROWTOPIA_CONFIG.nameLetters : merged.nameLetters)
    .replace(/[^a-zA-Z]/g, '');
  const nameLengthRaw = Number.parseInt(merged.nameLength, 10);
  const nameLength = Number.isFinite(nameLengthRaw) ? Math.min(20, Math.max(4, nameLengthRaw)) : DEFAULT_GROWTOPIA_CONFIG.nameLength;
  if (!nameLetters) nameLetters = DEFAULT_GROWTOPIA_CONFIG.nameLetters;

  if (!Number.isFinite(protocol) || protocol <= 0) {
    throw new Error('protocol must be a positive number');
  }
  if (!version) {
    throw new Error('version cannot be empty');
  }
  if (!Number.isFinite(fz)) {
    throw new Error('fz must be a number');
  }
  if (!Number.isFinite(zf)) {
    throw new Error('zf must be a number');
  }
  if (!platformId) {
    throw new Error('platformId cannot be empty');
  }

  return { protocol, version, fz, zf, platformId, nameLetters, nameLength };
}

// =============================================================================
// PERF FIX (2026-09-24): sebelumnya getGrowtopiaConfig() bikin MongoClient BARU
// + connect + close SETIAP kali dipanggil. loginPacket() memanggilnya sekali per
// akun, jadi 1000 akun = 1000 handshake Mongo. Itu murni overhead (~50-200ms).
// Sekarang: cache in-memory dengan TTL + single shared client.
// =============================================================================
const CONFIG_CACHE_TTL_MS = Math.max(
  5000,
  parseInt(process.env.GROWTOPIA_CONFIG_CACHE_MS || '300000', 10)
);

let _configCache = null;
let _configCacheAt = 0;
let _configInflight = null;
let _sharedClient = null;

async function getSharedClient() {
  if (_sharedClient) return _sharedClient;
  _sharedClient = new MongoClient(getMongoUri(), {
    maxPoolSize: 5,
    serverSelectionTimeoutMS: 5000
  });
  await _sharedClient.connect();
  return _sharedClient;
}

function invalidateGrowtopiaConfigCache() {
  _configCache = null;
  _configCacheAt = 0;
}

async function fetchGrowtopiaConfig() {
  const client = await getSharedClient();
  const doc = await client
    .db(getSettingsDbName())
    .collection('settings')
    .findOne({ key: SETTING_KEY });

  return normalizeGrowtopiaConfig(doc && doc.value ? doc.value : DEFAULT_GROWTOPIA_CONFIG);
}

async function getGrowtopiaConfig({ force = false } = {}) {
  const now = Date.now();
  if (!force && _configCache && now - _configCacheAt < CONFIG_CACHE_TTL_MS) {
    return _configCache;
  }
  if (_configInflight) return _configInflight;

  _configInflight = (async () => {
    try {
      const cfg = await fetchGrowtopiaConfig();
      _configCache = cfg;
      _configCacheAt = Date.now();
      return cfg;
    } catch (error) {
      console.warn(`[GrowtopiaConfig] Using defaults: ${error.message}`);
      // Kalau sudah pernah dapat config valid, jangan turun ke default hanya
      // karena Mongo hiccup — pakai cache lama.
      if (_configCache) return _configCache;
      return { ...DEFAULT_GROWTOPIA_CONFIG };
    } finally {
      _configInflight = null;
    }
  })();

  return _configInflight;
}

async function updateGrowtopiaConfig(input) {
  const value = normalizeGrowtopiaConfig(input);
  let client;
  try {
    client = new MongoClient(getMongoUri());
    await client.connect();
    await client
      .db(getSettingsDbName())
      .collection('settings')
      .updateOne(
        { key: SETTING_KEY },
        {
          $set: {
            key: SETTING_KEY,
            value,
            updatedAt: new Date()
          },
          $setOnInsert: { createdAt: new Date() }
        },
        { upsert: true }
      );
    invalidateGrowtopiaConfigCache();
    return value;
  } finally {
    if (client) await client.close().catch(() => {});
  }
}

module.exports = {
  DEFAULT_GROWTOPIA_CONFIG,
  getGrowtopiaConfig,
  updateGrowtopiaConfig,
  invalidateGrowtopiaConfigCache,
  normalizeGrowtopiaConfig
};
