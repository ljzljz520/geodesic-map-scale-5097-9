#!/usr/bin/env node
/* 由 assets/map_data.js 生成 data/map_data.json（Python 独立复算的输入） */
const fs = require('fs');
const path = require('path');
const data = require('../assets/map_data.js');
const out = path.join(__dirname, '..', 'data', 'map_data.json');
fs.writeFileSync(out, JSON.stringify(data, null, 2) + '\n');
console.log('wrote', out, (fs.statSync(out).size / 1024).toFixed(1) + ' KB');
