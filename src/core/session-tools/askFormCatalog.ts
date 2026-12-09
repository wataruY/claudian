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
  ListApi as BasicListApi,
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

/** Most suggestions one TagPicker or TextField shows. */
export const SUGGESTIONS_MAX = 5;

// ChoicePicker already is "a labelled list of string values bound to a string array", so TagPicker
// and NotePicker keep its label, checks and value and replace the fixed options with open-ended
// entries. The primitives come from the same schemas, which keeps this file free of a direct zod
// dependency.
const choiceShape = ChoicePickerApi.schema.shape;
const optionShape = choiceShape.options.element.shape;
const flag = choiceShape.filterable.unwrap().removeDefault();

/** Suggested entries with the reason for each, shared by the completion pickers. */
function pickerSuggestions(max: number, listed: string, why: string) {
  return choiceShape.options.element
    .omit({ label: true })
    .extend({
      description: optionShape.value.describe(why).optional(),
      recommended: flag.optional(),
    })
    .strict()
    .array()
    .max(max)
    .describe(listed)
    .optional();
}

const TagPickerApi: ComponentApi = {
  name: 'TagPicker',
  schema: ChoicePickerApi.schema
    .omit({ options: true, variant: true, displayStyle: true, filterable: true })
    .extend({
      suggestions: pickerSuggestions(SUGGESTIONS_MAX, 'Tags you suggest, each with the reason; shown beside the field.', 'Why you recommend this tag, plain text.'),
      allowNew: flag.describe('Whether the user may enter tags the vault does not have; default true.').optional(),
      max: SliderApi.schema.shape.max.int().positive().describe('The most tags that may be chosen.').optional(),
    }).strict(),
} as ComponentApi;

// A suggestion is a proposal: its value reaches the field only when the person clicks Use.
const FieldSuggestionSchema = choiceShape.options.element
  .omit({ label: true })
  .extend({
    value: optionShape.value.min(1).describe('The text Use puts in the field; may span several lines.'),
    description: optionShape.value.describe('Why you suggest it, plain text.').optional(),
  })
  .strict();

const TextFieldWithSuggestionsApi: ComponentApi = {
  name: 'TextField',
  schema: TextFieldApi.schema
    .extend({
      suggestions: FieldSuggestionSchema
        .array()
        .max(SUGGESTIONS_MAX)
        .describe('Values you propose, each with its reason; shown under the field and written only when the person clicks Use.')
        .optional(),
    }).strict(),
} as ComponentApi;

// Options were open to any key before, so a misspelt flag was dropped without a word. Strict makes it
// an error the model can fix; `suggested` marks a proposal, which shows a badge and is never checked on its own.
const ChoicePickerWithSuggestionsApi: ComponentApi = {
  name: 'ChoicePicker',
  schema: ChoicePickerApi.schema
    .extend({
      options: choiceShape.options.element
        .extend({
          description: optionShape.value.describe('Markdown shown under the label on a card; for a suggestion, why you suggest it.').optional(),
          suggested: flag.describe('Marks an option you suggest: it shows a Suggested badge and starts unchecked.').optional(),
        })
        .strict()
        .array()
        .describe('The list of available options to choose from.'),
    }).strict(),
} as ComponentApi;

// A vault file path or, with allowUrls, an http(s) link. The decoder checks the paths against the
// folder and the links against allowUrls; the renderer checks that a suggested path exists.
const NotePickerApi: ComponentApi = {
  name: 'NotePicker',
  schema: ChoicePickerApi.schema
    .omit({ options: true, variant: true, displayStyle: true, filterable: true })
    .extend({
      suggestions: pickerSuggestions(SUGGESTIONS_MAX, 'Notes you suggest as vault paths, each with the reason; shown beside the field.', 'Why you recommend this note or link, plain text.'),
      folder: optionShape.value.describe('Only files under this vault folder are offered, e.g. "records/".').optional(),
      allowUrls: flag.describe('Whether the user may enter an http(s) link; default false.').optional(),
      max: SliderApi.schema.shape.max.int().positive().describe('The most entries that may be chosen.').optional(),
    }).strict(),
} as ComponentApi;

export const LIST_MAX_ROWS = 50;

// A List repeats its template once per item of the array at `path`. `children` keeps the basic
// union so web_core still marks the template as a child reference; decode rejects a fixed array.
// Rows are capped by `max` (default and ceiling LIST_MAX_ROWS); the template counts once.
const ListComponentApi: ComponentApi = {
  name: 'List',
  schema: BasicListApi.schema
    .omit({ direction: true, align: true, listStyle: true })
    .extend({
      addLabel: DynamicStringSchema.describe('Text of the button that adds a row.').optional(),
      label: DynamicStringSchema.describe('Label shown above the rows.').optional(),
      min: SliderApi.schema.shape.max.int().nonnegative().describe('Fewest rows; Remove is disabled at this count.').optional(),
      max: SliderApi.schema.shape.max.int().positive().max(LIST_MAX_ROWS).describe(`Most rows; default and ceiling ${LIST_MAX_ROWS}.`).optional(),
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
      TextApi, ColumnApi, RowApi, CardApi, ExplainedApi, DividerApi, ListComponentApi,
      TextFieldWithSuggestionsApi, CheckBoxApi, ChoicePickerWithSuggestionsApi, TagPickerApi, NotePickerApi, SliderApi, DateTimeInputApi,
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
