module.exports = {
  apps: [
    {
      name: 'prime-backend',
      script: 'server/index.js',
      instances: 1,
      exec_mode: 'fork',
      env: {
        NODE_ENV: 'production',
        PORT: 10000,
      },
      max_memory_restart: '1G',
      autorestart: true,
      watch: false,
      log_date_format: 'YYYY-MM-DD HH:mm:ss Z',
      error_file: 'logs/backend-error.log',
      out_file: 'logs/backend-out.log',
    },
    {
      name: 'prime-frontend',
      cwd: 'apps/frontend',
      script: 'node_modules/next/dist/bin/next',
      args: 'start -p 3000',
      instances: 1,
      exec_mode: 'fork',
      env: {
        NODE_ENV: 'production',
        PORT: 3000,
        BACKEND_URL: 'http://127.0.0.1:10000',
      },
      max_memory_restart: '1G',
      autorestart: true,
      watch: false,
      log_date_format: 'YYYY-MM-DD HH:mm:ss Z',
      error_file: 'logs/frontend-error.log',
      out_file: 'logs/frontend-out.log',
    },
  ],
};
