import csv, hashlib, io, json, os, tempfile
from datetime import datetime, timezone
from decimal import Decimal, InvalidOperation
from pathlib import Path
CSV_PATH = Path(os.environ.get('REBUYA_CSV', 'rebuya.csv'))
DB_PATH = Path(os.environ.get('REBUYA_DB', 'experiments/rebuya/monitor-pilot.json'))
def sync(raw, data, now):
    digest = hashlib.sha256(raw).hexdigest()
    reader = csv.DictReader(io.StringIO(raw.decode('utf-8-sig'), newline=''), strict=True)
    required = {'Aisle','Brand','Model','Page','Sellers','Offers','Lowest USD','Conditions','Last checked (UTC)'}
    if not reader.fieldnames or not required.issubset(reader.fieldnames) or len(set(reader.fieldnames)) != len(reader.fieldnames): raise ValueError('Invalid source header')
    products = data['products']
    lookup = {p['source_page']: p for p in products}
    if len(lookup) != len(products): raise ValueError('Duplicate product identities')
    seen, changes, count = set(), [], 0
    for row in reader:
        count += 1
        if None in row or any(v is None for v in row.values()): raise ValueError('Malformed CSV')
        url = row['Page'].strip()
        if url not in lookup: continue
        if url in seen: raise ValueError('Duplicate source page')
        seen.add(url); product = lookup[url]
        if row['Aisle'].strip().lower() != 'monitors' or row['Brand'].strip().casefold() != product['brand'].casefold() or product['model'].casefold() not in row['Model'].casefold(): raise ValueError('Identity mismatch')
        condition = row['Conditions'].strip().lower()
        if condition not in ('openbox','refurb'): continue
        try:
            price = Decimal(row['Lowest USD'])
            if not price.is_finite() or price <= 0 or price != price.quantize(Decimal('.01')): raise ValueError('Invalid price')
            if int(row['Offers']) < 1 or int(row['Sellers']) < 1: raise ValueError('Invalid counts')
            checked = datetime.strptime(row['Last checked (UTC)'].strip(), '%Y-%m-%d %H:%M').replace(tzinfo=timezone.utc)
        except (InvalidOperation, ValueError) as exc: raise ValueError('Invalid source record') from exc
        timestamp = checked.isoformat().replace('+00:00','Z')
        if checked > now: raise ValueError('Future source check')
        existing = [o for o in product['observations'] if o['model_checked_at'] == timestamp and o['condition'] == condition]
        cents = int(price * 100)
        if existing:
            if any(Decimal(str(o['price_usd'])) != price for o in existing): raise ValueError('Conflicting same-time record')
            continue
        changes.append((product, {'model_checked_at':timestamp,'price_usd':cents/100,'condition':condition,'snapshot_sha256':digest}))
    if count < 1000: raise ValueError('Suspiciously short source file')
    if not changes: return False
    for product, observation in changes:
        product['observations'].append(observation)
        product['observations'].sort(key=lambda x:(x['model_checked_at'],x['condition']))
    data['snapshots'][digest] = {'ingested_at':now.isoformat().replace('+00:00','Z')}
    return True
def main():
    data = json.loads(DB_PATH.read_text(encoding='utf-8'))
    if not sync(CSV_PATH.read_bytes(), data, datetime.now(timezone.utc)):
        print('No new model checks; archive unchanged.')
        return
    content = json.dumps(data, indent=2, ensure_ascii=False) + chr(10)
    fd, name = tempfile.mkstemp(dir=DB_PATH.parent, prefix='.rebuya-', suffix='.tmp')
    try:
        with os.fdopen(fd, 'w', encoding='utf-8', newline=chr(10)) as f: f.write(content)
        os.replace(name, DB_PATH)
    finally:
        if os.path.exists(name): os.unlink(name)
    print('Archive updated with newly reported model checks.')
if __name__ == '__main__': main()

