'use strict';
/** Detector registry. Order here is NOT significant: findings are sorted before output. */
const otpRequest = require('./otpRequest');
const piiDisclosure = require('./piiDisclosure');
const disclosures = require('./disclosures');
const preVerification = require('./preVerification');
const phraseRules = require('./phraseRules');
const callingHours = require('./callingHours');
const conversationRules = require('./conversationRules');

const DEFAULT_DETECTORS = [
  otpRequest,
  piiDisclosure,
  ...disclosures,
  preVerification,
  ...phraseRules,
  callingHours,
  ...conversationRules,
];

module.exports = { DEFAULT_DETECTORS };
