const { before } = require("node:test");

// Git hooks can redirect fixture writes and the code under test's reads away from their cwd.
// Isolate once for the file so overlapping tests cannot restore the caller's Git settings early.
before((t) => {
  const inherited = process.env;
  t.after(() => {
    process.env = inherited;
  });
  process.env = {
    ...Object.fromEntries(Object.entries(inherited).filter(([name]) => !/^GIT_/i.test(name))),
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
  };
});
