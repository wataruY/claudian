import { Catalog, type ComponentApi } from '@a2ui/web_core/catalog';

// The deep imports below skip the package's `basic_catalog` entry point, which also builds the Lit
// custom elements (`customElements.define`, shadow DOM) that cannot be unregistered when Obsidian
// reloads a plugin. Only the schema and function modules are used; they depend on zod alone. The
// path is internal to the pinned 0.17.0 release, so the version is checked for exact parity.
import {
  CardApi,
  CheckBoxApi,
  ChoicePickerApi,
  ColumnApi,
  DateTimeInputApi,
  DividerApi,
  RowApi,
  SliderApi,
  TextApi,
  TextFieldApi,
} from '../../../node_modules/@a2ui/web_core/src/v0_9/basic_catalog/components/basic_components.js';
import {
  AndImplementation,
  EmailImplementation,
  FormatDateImplementation,
  FormatNumberImplementation,
  FormatStringImplementation,
  LengthImplementation,
  NotImplementation,
  NumericImplementation,
  OrImplementation,
  PluralizeImplementation,
  RegexImplementation,
  RequiredImplementation,
} from '../../../node_modules/@a2ui/web_core/src/v0_9/basic_catalog/functions/basic_functions.js';
import { DynamicStringSchema } from '../../../node_modules/@a2ui/web_core/src/v0_9/schema/common-types.js';

export const ASK_FORM_CATALOG_ID = 'claudian-form';

/**
 * Claudian's own component: a Markdown description (text and vault embeds such as `![[img.png]]`)
 * shown above `child`. It extends Card's schema, so web_core checks `child` like any other reference.
 */
const ExplainedApi: ComponentApi = {
  name: 'Explained',
  schema: CardApi.schema.extend({
    description: DynamicStringSchema.describe('Markdown shown above the child; vault files embed as ![[path/in/vault.png]] or ![[Note]].'),
  }).strict(),
} as ComponentApi;

let catalog: Catalog<ComponentApi> | undefined;

/**
 * The A2UI v0.9 basic catalog restricted to what the inline form renders. `openUrl` and the
 * components that need media, navigation or buttons are absent, so web_core rejects them.
 * Built on first use: the form tool is rare and the schemas are not free to assemble.
 */
export function getAskFormCatalog(): Catalog<ComponentApi> {
  catalog ??= new Catalog(
    ASK_FORM_CATALOG_ID,
    '0.9',
    [
      TextApi, ColumnApi, RowApi, CardApi, ExplainedApi, DividerApi,
      TextFieldApi, CheckBoxApi, ChoicePickerApi, SliderApi, DateTimeInputApi,
    ],
    [
      RequiredImplementation, RegexImplementation, LengthImplementation, NumericImplementation,
      EmailImplementation, FormatStringImplementation, FormatNumberImplementation,
      FormatDateImplementation, PluralizeImplementation, AndImplementation, OrImplementation,
      NotImplementation,
    ],
  );
  return catalog;
}
