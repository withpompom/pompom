// Loaded only by the Worker constructor in test/setup.ts, before a worker opens any database.
import { testWorkerAcl } from "./worker-acl.ts";

await testWorkerAcl();
