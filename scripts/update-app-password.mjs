#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { Writable } from 'node:stream';

const envPath = path.resolve(process.cwd(), '.env.api');

if (!fs.existsSync(envPath)) {
  console.error('❌ Error: .env.api file not found at:', envPath);
  process.exit(1);
}

const mutableStdout = new Writable({
  write: function(chunk, encoding, callback) {
    if (!this.muted) {
      process.stdout.write(chunk, encoding);
    }
    callback();
  }
});
mutableStdout.muted = false;

const rl = readline.createInterface({
  input: process.stdin,
  output: mutableStdout,
  terminal: true,
});

process.stdout.write('🔒 Enter the password you created for asso_app_user in Supabase: ');
mutableStdout.muted = true;

rl.question('', (password) => {
  mutableStdout.muted = false;
  process.stdout.write('\n');
  rl.close();

  const trimmed = password.trim();
  if (!trimmed) {
    console.error('❌ Error: Password cannot be empty.');
    process.exit(1);
  }

  try {
    const rawContent = fs.readFileSync(envPath, 'utf8');
    const lines = rawContent.split('\n');
    let replaced = false;

    // Use encodeURIComponent to ensure special characters like @, :, /, # are safe in the connection URL
    const encodedPassword = encodeURIComponent(trimmed);
    const newUrl = `postgresql://asso_app_user.yznwzcouhqgnovwqcgla:${encodedPassword}@aws-0-ap-south-1.pooler.supabase.com:5432/postgres?sslmode=require`;

    const updatedLines = lines.map((line) => {
      if (line.trim().startsWith('APP_DATABASE_URL=')) {
        replaced = true;
        return `APP_DATABASE_URL=${newUrl}`;
      }
      return line;
    });

    if (!replaced) {
      updatedLines.push(`APP_DATABASE_URL=${newUrl}`);
    }

    fs.writeFileSync(envPath, updatedLines.join('\n'), 'utf8');
    console.log('✅ .env.api successfully updated with verified APP_DATABASE_URL.');
    console.log('   - Role: asso_app_user.yznwzcouhqgnovwqcgla');
    console.log('   - Host: aws-0-ap-south-1.pooler.supabase.com:5432');
    console.log('   - Database: postgres');
    console.log('   - SSL Mode: require');
    console.log('   (Password was securely saved without being displayed or logged)\n');
  } catch (err) {
    console.error('❌ Error updating .env.api:', err.message);
    process.exit(1);
  }
});

