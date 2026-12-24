// A throwaway database with every migration applied.
'use strict';

const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { connect } = require('../../src/db');

const MIGRATE = path.join(__dirname, '..', '..', 'scripts', 'migrate.js');

async function createScratchDatabase(label) {
  const name = 'nvr_test_' + label + '_' + process.pid;
  const admin = await connect();
  await admin.query('CREATE DATABASE ' + name);
  execFileSync(process.execPath, [MIGRATE], { env: { ...process.env, PGDATABASE: name } });
  return {
    name,
    admin,
    async drop() {
      await admin.query('DROP DATABASE IF EXISTS ' + name + ' WITH (FORCE)');
      await admin.end();
    },
  };
}

module.exports = { createScratchDatabase };
