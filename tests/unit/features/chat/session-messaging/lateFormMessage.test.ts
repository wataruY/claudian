import { lateFormText } from '@/features/chat/session-messaging/lateFormMessage';

describe('late form messages', () => {
  it('sends the answer as a form_response with its title escaped', () => {
    expect(lateFormText({ kind: 'answer', title: 'Release "A" <beta>', values: { env: ['prod'] } }))
      .toBe('<form_response title="Release &quot;A&quot; &lt;beta&gt;">{"values":{"env":["prod"]}}</form_response>');
  });

  it('sends a request as a form_request naming the formId the agent continues the form by', () => {
    expect(lateFormText({ kind: 'request', formId: 'form:1', title: 'Plan', request: 'Why prod?', values: { env: ['staging'] } }))
      .toBe('<form_request formId="form:1" title="Plan">{"request":"Why prod?","values":{"env":["staging"]}}</form_request>');
  });

  it('omits the title attribute when the form has none', () => {
    expect(lateFormText({ kind: 'request', formId: 'form:2', request: 'Hm', values: {} }))
      .toBe('<form_request formId="form:2">{"request":"Hm","values":{}}</form_request>');
  });
});
