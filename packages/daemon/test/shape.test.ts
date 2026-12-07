// A hot reload swaps code, not data: a change to what a type stores goes to a full build (spike 18: a stored property
// added to a view struct crashed the host every time, and nothing said so).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { shapeChange, shapes } from '../src/capture/shape.ts';

const view = `
import SwiftUI

/// A sheet with a "{" in its comment.
struct NearbySheet: View {
    @State private var query = ""
    @Environment(\\.dismiss) private var dismiss
    let store: IncidentStore
    var title: String { "Nearby {" }
    var count: Int = 0 {
        didSet { print(count) }
    }
    lazy var formatter: DateFormatter = {
        let f = DateFormatter()
        return f
    }()
    static let shared = 1

    var body: some View {
        let local = 1
        List { Text("Hi \\(local)") }
    }

    private struct Row: View {
        let incident: Incident
        var body: some View { Text(incident.title) }
    }

    func helper() -> Int { var x = 0; x += 1; return x }
}

enum Urgency: String { case a1, a2
    case prio1 = "p1"
    var words: String { rawValue }
}

extension NearbySheet {
    var extra: Int { 1 }
}
`;

test('stored properties, cases and headers are read per type; computed ones, statics and locals are not', () => {
  const found = shapes(view);
  assert.deepEqual([...found.keys()], ['NearbySheet', 'NearbySheet.Row', 'Urgency']);
  assert.deepEqual(found.get('NearbySheet')!.stored, [
    '@State private var query = ""',
    '@Environment(\\.dismiss) private var dismiss',
    'let store: IncidentStore',
    'var count: Int = 0 {…}',
    'lazy var formatter: DateFormatter = {…}()',
  ]);
  assert.deepEqual(found.get('NearbySheet.Row')!.stored, ['let incident: Incident']);
  assert.deepEqual(found.get('Urgency')!.cases, ['case a1, a2', 'case prio1 = ""']);
  assert.equal(found.get('Urgency')!.header, 'enum Urgency: String');
});

test('a change inside a body reloads; a change to what a type stores builds', () => {
  const edit = (from: string, to: string) => { assert.ok(view.includes(from), from); return view.replace(from, to); };
  assert.equal(shapeChange(view, edit('List { Text("Hi', 'List { Text("Hello')), undefined, 'body');
  assert.equal(shapeChange(view, edit('var title: String { "Nearby {" }', 'var title: String { "Close by" }')), undefined, 'computed property');
  assert.equal(shapeChange(view, edit('return x }', 'return x * 2 }')), undefined, 'function');
  assert.equal(shapeChange(view, edit('    func helper', '    func added() {}\n    func helper')), undefined, 'a new function');
  assert.equal(shapeChange(view, edit('// A sheet', '// A var sheet: Int')), undefined, 'a comment');
  // The spike's crash: a stored property on the view struct.
  assert.match(shapeChange(view, edit('    let store: IncidentStore\n', '    let store: IncidentStore\n    var spikeFlag = false\n'))!, /stored property of NearbySheet/);
  assert.match(shapeChange(view, edit('    let store: IncidentStore\n', ''))!, /stored property of NearbySheet/, 'removed');
  assert.match(shapeChange(view, edit('let incident: Incident', 'let incident: Incident?'))!, /stored property of NearbySheet.Row/, 'retyped, nested');
  assert.match(shapeChange(view, edit('@State private var query = ""', '@State private var query = 0'))!, /stored property/, 'retyped by its initial value');
  assert.match(shapeChange(view, edit('case prio1', 'case prio2 = "p2"\n    case prio1'))!, /case of Urgency/);
  assert.match(shapeChange(view, edit('struct NearbySheet: View {', 'struct NearbySheet: View, Equatable {'))!, /declaration changed/);
  assert.match(shapeChange(view, `${view}\nstruct Added { let a: Int }\n`)!, /Added is new/);
  assert.match(shapeChange(undefined, view)!, /new or gone/);
});

test('a stored property added to a class is caught the same way', () => {
  const store = 'import Observation\n@Observable final class IncidentStore {\n    var incidents: [Incident] = []\n    var visible: [Incident] { incidents.filter { $0.live } }\n}\n';
  assert.equal(shapeChange(store, store.replace('$0.live', '!$0.done')), undefined);
  assert.match(shapeChange(store, store.replace('    var visible', '    var spikeCount = 0\n    var visible'))!, /stored property of IncidentStore/);
});
