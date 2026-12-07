import { useEffect, useState } from 'react';
import { acknowledgeCaptureGrantFromPopup } from '@project/extension/src/services/active-tab-permission-request';
import { asbError } from '@project/common/util/log';

type Request = Awaited<ReturnType<typeof acknowledgeCaptureGrantFromPopup>>;

export const useRequestingActiveTabPermission = () => {
    const [request, setRequest] = useState<Request | false>();
    useEffect(() => {
        void acknowledgeCaptureGrantFromPopup()
            .then((pending) => setRequest(pending ?? false))
            .catch((error) => {
                asbError('permissions', error);
                setRequest(false);
            });
    }, []);

    return {
        requestingActiveTabPermission: request === undefined ? undefined : request !== false,
        tabRequestingActiveTabPermission: request || undefined,
    };
};
