import firebaseRulesPlugin from '@firebase/eslint-plugin-security-rules';

export default [
  {
    ignores: ['dist/**/*', 'node_modules/**/*', 'images/**/*', 'firebase-sync.js'],
  },
  firebaseRulesPlugin.configs['flat/recommended'],
];
