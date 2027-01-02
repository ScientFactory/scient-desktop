# Scientex integration

This adapter connects a Scientex session to a project owner. It depends only on the matching Scientex release. It needs no DOM or React.

Use `bindScientex(mapRange)` to create the session factory for a host's immutable project snapshot. A mapping proves which physical file and occurrence a display edit addresses. The host still decides whether to accept the write. Use `commitScientexEdit` to check availability, route accepted writes to project recovery or the single-file checkpoint, update history and schedule change notification. The application supplies actual file leases, storage, revision IDs and navigation.

Build with `pnpm run build` here and use `npm pack ./dist`. Install both the Scientex and integration archives in the consumer.
