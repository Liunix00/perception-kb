
import Ajv2020 from 'ajv/dist/2020';
import { mapSchema, nodeSchema, catalogSchema, trashManifestSchema } from './schema';

const ajv = new Ajv2020({ allErrors: true, strict: false });

const validators = {
  map: ajv.compile(mapSchema),
  node: ajv.compile(nodeSchema),
  catalog: ajv.compile(catalogSchema),
  manifest: ajv.compile(trashManifestSchema),
};

export type DocType = keyof typeof validators;

/** 返回第一处不符合格式的说明；合格返回 null。 */
export function validateDoc(type: DocType, value: unknown): string | null {
  const validate = validators[type];
  if (validate(value)) return null;
  const errs = (validate.errors ?? []).slice(0, 4).map((e) => (e.instancePath || '/') + ' ' + (e.message ?? ''));
  return errs.join('；');
}
