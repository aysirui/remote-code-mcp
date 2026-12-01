import { Global, Module } from '@nestjs/common'

import { Resource } from './resource'

/** 全局共享内置资源加载器及进程级缓存。 */
@Global()
@Module({ providers: [Resource], exports: [Resource] })
export class ResourceModule {}
