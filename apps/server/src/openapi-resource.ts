interface ClosableResource {
  close(): unknown;
}

export async function withOpenApiResources<
  Connection extends ClosableResource,
  Server extends ClosableResource,
  Result,
>(
  dataDir: string,
  createConnection: () => Connection,
  createServer: (connection: Connection) => Server,
  useServer: (server: Server) => Result | Promise<Result>,
  removeDataDir: (dataDir: string) => unknown,
): Promise<Result> {
  let connection: Connection | undefined;
  let server: Server | undefined;

  try {
    connection = createConnection();
    server = createServer(connection);
    return await useServer(server);
  } finally {
    try {
      await server?.close();
    } finally {
      try {
        connection?.close();
      } finally {
        await removeDataDir(dataDir);
      }
    }
  }
}
