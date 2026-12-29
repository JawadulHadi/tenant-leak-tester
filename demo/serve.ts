import { startDemo } from './app';

/** Runs the demo API, without its bugs, until stopped. CI uses it to try the GitHub Action. */
void startDemo(false, 3000).then(({ url }) => console.log(`Demo API at ${url}`));
