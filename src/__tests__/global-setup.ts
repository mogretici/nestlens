import Database from 'better-sqlite3';
import { nativeAddonProblem } from './support/native-addons';

export default function refuseAMismatchedNode(): void {
  const problem = nativeAddonProblem(() => new Database(':memory:').close());
  if (problem) throw new Error(problem);
}
