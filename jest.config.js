module.exports = {
  moduleFileExtensions: ["js", "ts", "json"],
  transform: {
    "^.+\\.ts$": "ts-jest",
  },
  testPathIgnorePatterns: ["/node_modules/", "/__tests__/reference/"],
  setupFilesAfterEnv: ["jest-expect-message", "./src/setup-jest.ts"],
  collectCoverageFrom: ["src/lib/**/*.{js,ts}", "!src/lib/__tests__/reference/**"],
};
