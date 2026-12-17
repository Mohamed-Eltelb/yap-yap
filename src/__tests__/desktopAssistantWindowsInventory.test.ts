import { expect,it } from 'vitest';
import {extractRegisteredDesktopAssistantApps as extract} from '../../electron/desktopAssistantWindowsInventory';
it('keeps distinct eligible registered GUI names and rejects malicious or nonpackaged rows', () => {
 const row = {Name:'ChatGPT', AppID:'OpenAI.Codex_2p2nqsd0c76g0!App'};
 expect(extract([row,row,{...row, Name:'PowerShell'},{Name:'Fake',AppID:'C:\\fake.exe'}], () => true, () => true)).toEqual([{label:row.Name,aumid:row.AppID}]);
 expect(extract([row], () => false, () => true)).toEqual([]);
 expect(extract([row], () => true, () => false)).toEqual([]);
});
