import { Global, Module } from '@nestjs/common'

import { DatabaseService } from './database.service'

/** 数据库连接由单一全局 DatabaseService 提供，避免各业务模块重复创建连接池。 */
@Global()
@Module({ providers: [DatabaseService], exports: [DatabaseService] })
export class DatabaseModule {}
