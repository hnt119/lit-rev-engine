"""Durable navigation is an owned hint, separate from research and authority."""
from copy import deepcopy
import pytest
from fastapi.testclient import TestClient
from src.web_api.app import create_app
from test_board_passage_flow import flow


def data(c):
    return {'schema_version': 'mvp.last-review.v1', **c.scope,
            'paper_id': c.definition['paper_ids'][0], 'field_id': 'diet:field'}


def save(c, value=None, version=0, **extra):
    return c.client.put(c.root + '/drafts/last-review', json={
        'version': version, 'data': data(c) if value is None else value, **extra})


def test_restart_and_new_ui_session_restore_exact_owned_historical_cell_without_research_changes(flow):
    c = flow
    counts = (c.sources.search_calls, c.sources.prepare_calls, len(c.ranker.corpora))
    assert c.client.get(c.root + '/drafts/last-review').json()['version'] == 0
    assert save(c).status_code == 200
    revision = c.client.post(c.board + '/revisions', json={**c.request,
        'request_id': 'new-definition', 'expected_revision_id': c.scope['board_revision_id'],
        'question': 'A later definition'} )
    assert revision.status_code == 200, revision.text
    before = c.client.get(c.board + '/exports', params={'format': 'json', 'revision_id': c.scope['board_revision_id']}).json()
    # Historical navigation remains writable, while evidence stays read-only.
    assert save(c, version=1).status_code == 200
    reopened = TestClient(create_app(c.tmp, services={'saved_example': c.engine}), base_url='http://127.0.0.1:8765')
    reopened.cookies.update(c.client.cookies)
    retained = reopened.get(c.root + '/drafts/last-review')
    assert retained.status_code == 200 and retained.json()['data'] == data(c)
    historical = reopened.get(c.board, params={'revision_id': c.scope['board_revision_id']})
    assert historical.json()['freshness'] == 'historical'
    export = reopened.get(c.board + '/exports', params={'format': 'json', 'revision_id': c.scope['board_revision_id']}).json()
    assert export == before
    assert counts == (c.sources.search_calls, c.sources.prepare_calls, len(c.ranker.corpora))
    assert all(cell['head'] is None for cell in historical.json()['cells'])


def test_competing_tabs_cas_and_explicit_next_open_preserve_other_drafts(flow):
    c = flow
    untouched = {'version': 0, 'data': {'question': 'separate retained research draft', 'top_k': 5}}
    assert c.client.put(c.root + '/drafts/evidence', json=untouched).status_code == 200
    assert save(c).status_code == 200
    other = {**data(c), 'paper_id': c.definition['paper_ids'][1]}
    assert save(c, other).status_code == 409
    assert c.client.get(c.root + '/drafts/last-review').json()['data'] == data(c)
    assert save(c, other, version=1).status_code == 200
    assert c.client.get(c.root + '/drafts/evidence').json()['data'] == untouched['data']


@pytest.mark.parametrize('bad', ['extra_text', 'missing_version', 'board', 'revision', 'paper', 'field', 'long'])
def test_invalid_or_foreign_metadata_never_replaces_last_good_location(flow, bad):
    c = flow
    assert save(c).status_code == 200
    invalid = deepcopy(data(c))
    if bad == 'extra_text': invalid['draft_text'] = 'must stay outside navigation'
    elif bad == 'missing_version': del invalid['schema_version']
    elif bad == 'long': invalid['paper_id'] = 'x' * 1001
    else: invalid[{'board': 'board_id', 'revision': 'board_revision_id', 'paper': 'paper_id', 'field': 'field_id'}[bad]] = 'foreign'
    assert save(c, invalid, version=1).status_code in {400, 404, 409, 422}
    assert c.client.get(c.root + '/drafts/last-review').json()['data'] == data(c)


def test_workspace_hint_never_grants_authority_or_sets_assessment_head(flow):
    c = flow
    assert save(c, expected_assessment_head='foreign').status_code == 422
    stranger = TestClient(c.app, base_url='http://127.0.0.1:8765')
    csrf = stranger.get('/api/v1/session').json()['csrf_token']
    stranger.headers.update({'Origin': 'http://127.0.0.1:3000', 'X-CSRF-Token': csrf})
    path = c.root + '/drafts/last-review'
    assert stranger.get(path).status_code in {403, 404}
    assert stranger.put(path, json={'version': 0, 'data': data(c)}).status_code in {403, 404}
    # Even retained corruption is rejected on restoration through the API.
    c.app.state.registry.put_draft(c.definition['workspace_id'], 'last-review', version=0, data={'bad': 'metadata'})
    tombstone = c.client.get(path).json()
    assert tombstone['version'] == 1 and tombstone['data'] == {}
    assert save(c, version=tombstone['version']).status_code == 200
    assert c.client.get(path).json()['data'] == data(c)
    assert c.client.get(c.root).status_code == 200


def test_deleted_definition_hint_is_sanitized_then_replaced_by_next_valid_cell(flow):
    c = flow
    assert save(c).status_code == 200
    later = c.client.post(c.board + '/revisions', json={**c.request,
        'request_id': 'replacement-definition', 'expected_revision_id': c.scope['board_revision_id'],
        'question': 'Accessible replacement'}).json()['definition']
    # Disposable fixture only: emulate an unavailable retained destination.
    with c.app.state.boards.store.transaction() as db:
        db.execute('DELETE FROM board_definitions WHERE id=?', (c.scope['board_revision_id'],))
    tombstone = c.client.get(c.root + '/drafts/last-review')
    assert tombstone.status_code == 200
    assert tombstone.json()['version'] == 1 and tombstone.json()['data'] == {}
    replacement = {**data(c), 'board_revision_id': later['revision_id']}
    assert save(c, replacement, version=tombstone.json()['version']).status_code == 200
    assert c.client.get(c.root + '/drafts/last-review').json()['data'] == replacement
