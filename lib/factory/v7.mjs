import { scanV6WithAcknowledgements, V6_PRODUCT_IDS } from './v6.mjs';

export const V7_PRODUCT_IDS = Object.freeze([...V6_PRODUCT_IDS, 'peertable']);

function empty() {
  return {
    presence_status: 'unverified',
    contract_version: '7.0',
    checks: [],
    runtime_errors: [],
    resolutions: [],
  };
}

function check(check_id, status, reason_code) {
  return { check_id, status, ...(reason_code ? { reason_code } : {}) };
}

// peertableは2026-12-02のオーナー裁定で廃止した。wire v7〜v9の固定集合には残すため、対象外として報告する。
export function retiredPeertableProduct() {
  return { ...empty(), presence_status: 'not_applicable', compatibility_status: 'unsupported', checks: [check('factory_management', 'skipped', 'retired_from_factory')] };
}

export async function scanV7WithAcknowledgements(options) {
  const prior = await scanV6WithAcknowledgements(options);
  const products = Object.fromEntries(
    V6_PRODUCT_IDS.map((id) => [id, { ...prior.report.products[id], contract_version: '7.0' }]),
  );
  products.peertable = retiredPeertableProduct();
  const report = {
    ...prior.report,
    schema_version: '7.0',
    reporter: { ...prior.report.reporter, version: '7.0.0' },
    products,
  };
  return {
    report,
    acknowledgements: {
      ...prior.acknowledgements,
      schema_version: '7.0',
    },
  };
}

export async function scanV7(options) {
  return (await scanV7WithAcknowledgements(options)).report;
}
