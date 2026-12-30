'use strict';

// BLM labels a township '35N 50E'; shown as 'T35N R50E'.
// Oregon and Washington already carry the letters, with leading zeros: 'T03N R21E'.
const townshipName = (column) => `CASE WHEN ${column} ~ '^T' THEN regexp_replace(${column}, '(T|R)0+(?=[0-9])', '\\1', 'g')
                                      ELSE 'T' || replace(${column}, ' ', ' R') END`;

module.exports = { townshipName };
