'use strict';

const LEGACY_CREATOR_UID = '7w8Sc6k8pSahL4vhEgIu8BZ2UCs2';
const CREATOR_EMAIL = 'mamadoumalald214@gmail.com';

function isCreatorAuth(auth) {
  return !!(auth && (
    auth.uid === LEGACY_CREATOR_UID ||
    (auth.token && auth.token.email_verified === true &&
      typeof auth.token.email === 'string' &&
      auth.token.email.trim().toLowerCase() === CREATOR_EMAIL)
  ));
}

module.exports = { isCreatorAuth };
