// Imported first by main.ts, so an older Node hears why before anything else fails in a stranger way.
const major = Number(process.versions.node.split('.')[0]);
if (!(major >= 26)) {
  console.error(`Avec needs Node 26 or later. This is Node ${process.versions.node}. Install a newer Node, or use the Avec release, which brings its own.`);
  process.exit(1);
}
export {};
