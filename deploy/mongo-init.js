// Runs once, on the first start of an empty Mongo volume (the image executes /docker-entrypoint-initdb.d/*.js as root).
// Makes the two least-privilege users the stack uses, so nothing but a person at a shell ever holds the root password:
//   nimbus_app    readWrite on nimbus-crm only (the api and the worker; MONGO_URI)
//   nimbus_backup backup role (mongodump; BACKUP_MONGO_URI in docs/backup.md)
// Passwords come from the container's environment; they are never in this file or in the logs.
const need = (name) => {
  const value = process.env[name]
  if (!value) throw new Error(`${name} is not set`)
  return value
}

const admin = db.getSiblingDB('admin')
admin.createUser({
  user: 'nimbus_app',
  pwd: need('MONGO_APP_PASSWORD'),
  roles: [{ role: 'readWrite', db: 'nimbus-crm' }],
})
admin.createUser({
  user: 'nimbus_backup',
  pwd: need('MONGO_BACKUP_PASSWORD'),
  roles: [{ role: 'backup', db: 'admin' }],
})
