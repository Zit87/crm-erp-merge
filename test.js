const assert = require('assert');
const { toRecords, merge, normPhone } = require('./core');
assert.strictEqual(normPhone('8 (999) 123-45-67'), '+79991234567');
assert.strictEqual(normPhone('+7 999 123 45 67'), '+79991234567');
assert.strictEqual(normPhone('123'), null);

const crm = [
  { id: 1, name: 'Ivan Old', phone: '89991112233', email: ' Ivan@X.ru ', amount: 100, updated_at: '2026-01-01T00:00:00Z', status: 'new' },
  { id: 2, name: 'Petr', phone: '+7 495 123-45-67', email: 'petr@a.ru', amount: 10, updated_at: '2026-02-01T00:00:00Z', status: 'new' },
  { id: 3, name: 'Anna', phone: '+74951234567', email: 'anna@a.ru', amount: 20, updated_at: '2026-02-01T00:00:00Z', status: 'new' },
  { id: 4, name: 'Bot', phone: '79990000000', email: 'bot@a.ru', amount: 5, updated_at: '2026-02-01T00:00:00Z', status: 'spam' },
  { id: 5, name: 'Nobody', phone: '12', email: 'bad', amount: 5, updated_at: '2026-02-01T00:00:00Z', status: 'new' },
  { id: 6, name: 'Oleg', phone: '', email: 'INFO@bestcompany.ru', amount: 1, updated_at: '2026-02-01T00:00:00Z', status: 'new' },
];
const erp = [
  { code: 'a', full_name: 'Ivan New', contacts: { phones: ['+79991112233', '+79995556677'], emails: [] }, balance: 50, changed: '2026-03-01T00:00:00Z' },
  { code: 'b', full_name: 'Ivan Chain', contacts: { phones: ['89995556677'], emails: ['ivan2@x.ru'] }, balance: 5, changed: '2026-01-15T00:00:00Z' },
  { code: 'c', full_name: 'Maria', contacts: { phones: ['+74951234567'], emails: ['maria@a.ru', 'info@bestcompany.ru'] }, balance: 7, changed: '2026-02-01T00:00:00Z' },
  { code: 'd', full_name: 'Sveta', contacts: { phones: [], emails: ['info@bestcompany.ru'] }, balance: 3, changed: '2026-02-01T00:00:00Z' },
];
const { recs, dropped } = toRecords(crm, erp);
const { result, shared } = merge(recs, dropped, crm.length, erp.length);
console.log(JSON.stringify(result, null, 1), shared);
assert.deepStrictEqual(shared, ['+74951234567', 'info@bestcompany.ru']);
assert.strictEqual(result.stats.records_dropped, 2);          // spam + нет контактов
const ivan = result.clients.find((c) => c.name === 'Ivan New');
assert.strictEqual(ivan.amount, 155);                         // 100+50+5 (цепочка через 2-й телефон)
assert.deepStrictEqual(ivan.sources, ['crm', 'erp']);
assert.strictEqual(result.stats.unique_clients, 6);
