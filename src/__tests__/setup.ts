import 'reflect-metadata';
import { installLoopbackListenGuard } from './support/loopback-listen';
import { installRedisDatabaseGuard } from './support/redis-database-guard';

installLoopbackListenGuard();
installRedisDatabaseGuard();
