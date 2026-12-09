export function postgresSetupHint(message) {
  if (message === 'PostgreSQL schema is not initialized') {
    return '当前 PostgreSQL 数据库缺少应用所需的表或函数。请在 Makers 部署记录中查看数据库迁移日志，确认迁移完成后重试。'
  }
  if (message === 'PostgreSQL configuration is incomplete') {
    return '当前部署缺少 PostgreSQL 绑定配置。请检查 Makers 项目是否已绑定目标数据库，并确认当前环境使用 MY_PG 变量前缀，再重新部署。'
  }
  return ''
}
